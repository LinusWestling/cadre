import {
  type AgentBackendInfo,
  type ApprovalMode,
  type ChatItem,
  type FileChange,
  type PermissionRequest,
  PROVIDERS,
  type SessionSummary,
  type ToolCall,
} from '@aieditor/shared';
import { type ReactNode, useMemo, useRef, useState } from 'react';
import { attempt } from '../../api/action.ts';
import { IconButton } from '../../design/controls.tsx';
import { Icon } from '../../design/Icon.tsx';
import { Menu, type MenuItem } from '../../design/Popover.tsx';
import { ProviderDot } from '../../design/ProviderDot.tsx';
import { RollingNumber } from '../../design/RollingNumber.tsx';
import { useModels } from '../../domains/agents/data.ts';
import { ModelControl } from '../../domains/agents/ModelControl.tsx';
import { type DraftPreset, rememberMode } from '../../domains/agents/picks.ts';
import { AgentLanes, type LaneReveal } from '../../domains/sessions/components/AgentLanes.tsx';
import { QuestionCard } from '../../domains/sessions/components/QuestionCard.tsx';
import { SessionLimits } from '../../domains/sessions/components/SessionLimits.tsx';
import { SpawnCards } from '../../domains/sessions/components/SpawnCard.tsx';
import { sessionControlLock } from '../../domains/sessions/composer.ts';
import { useSend, useSessionActions, useSpawnRequests, useTranscript } from '../../domains/sessions/data.ts';
import {
  claimPermissions,
  isSubagent,
  type LaneSession,
  laneSessions,
} from '../../domains/sessions/lanes.ts';
import { agentParts } from '../../domains/sessions/list.ts';
import {
  changedFilesTotals,
  isBusy,
  isQuestionRequest,
  sessionChangedFiles,
  toolCalls,
  worktreeLabel,
  yoloSpans,
} from '../../domains/sessions/logic.ts';
import { makeRel } from '../../domains/sessions/timeline.ts';
import { UsageStrip } from '../../domains/usage/UsageStrip.tsx';
import { useApp } from '../../state/app.tsx';
import { openInReview } from '../../state/reviewLink.ts';
import { Composer, type ComposerHandle, type ComposerImage } from './Composer.tsx';
import { CrashCard, LoginCard, RateCard } from './Failures.tsx';
import { AutoDelegateControl, HubItemCard, reportedChildren, requestHandoff } from './hub/index.ts';
import { YoloConfirm } from './Modes.tsx';
import { PermissionCard } from './PermissionCard.tsx';
import { RelaunchNotice } from './RelaunchNotice.tsx';
import { RevertModal } from './RevertModal.tsx';
import { SessionBranch } from './SessionBranch.tsx';
import { YoloTag } from './SessionTree.tsx';
import { Timeline } from './timeline/Timeline.tsx';
import { useStickToBottom } from './useStickToBottom.ts';

const wtLabel = (s: SessionSummary, repoPath: string | undefined) => worktreeLabel(s.worktreePath, repoPath);

/** Edits a session made, for the header's files pill. */
const changedFiles = (items: ChatItem[]) => changedFilesTotals(sessionChangedFiles(toolCalls(items)));

const NO_LANES: LaneSession[] = [];

/** The same array while no sub-agent changed: the session list is new on every event of every session. */
function useStableLanes(next: LaneSession[]): LaneSession[] {
  const ref = useRef(next);
  const same =
    ref.current.length === next.length &&
    next.every((l, i) => l.s === ref.current[i]?.s && l.depth === ref.current[i]?.depth);
  if (!same) ref.current = next;
  return ref.current;
}

export function Chat({
  s,
  parent,
  sessions,
  info,
  perms,
  repoPath,
  narrow,
  reloadAgents,
  onSelect,
  onClose,
  back,
  reveal,
  headerExtra,
  aboveComposer,
  onSent,
  onStartNew,
}: {
  s: SessionSummary;
  parent: SessionSummary | undefined;
  sessions: SessionSummary[];
  info: AgentBackendInfo | undefined;
  perms: PermissionRequest[];
  repoPath: string | undefined;
  narrow: boolean;
  reloadAgents: (refresh: boolean) => Promise<AgentBackendInfo[]>;
  onSelect: (id: string) => void;
  onClose: (id: string) => void;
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
}) {
  const { api, toast, setTab, repo } = useApp();
  const { items, loaded } = useTranscript(s.id);
  const [yoloAsk, setYoloAsk] = useState(false);
  const [modePending, setModePending] = useState(false);
  const [revert, setRevert] = useState<{ call: ToolCall; change: FileChange } | null>(null);
  const [menuAt, setMenuAt] = useState<HTMLElement | null>(null);
  const actions = useSessionActions(s.id);
  const sends = useSend(s.id);
  const composer = useRef<ComposerHandle>(null);
  const label = PROVIDERS[s.provider].label;
  const files = useMemo(() => changedFiles(items), [items]);
  // The agent's own change is in the working tree: open that side, not a staged change of the same file.
  const review = (paths: string[]) => {
    openInReview({ paths, side: 'unstaged' });
    setTab('review');
  };
  const yolo = useMemo(() => yoloSpans(items), [items]);
  // Sub-agents have no row in the sidebar: their lanes and their requests are in the chat they run in.
  const lanes = useStableLanes(useMemo(() => laneSessions(sessions, s.id), [sessions, s.id]));
  // A sub-agent's requests are answered here; a sub-session's in its own chat.
  const agentTitle = useMemo(
    () => new Map(lanes.filter((l) => isSubagent(l.s)).map((l) => [l.s.id, l.s.title])),
    [lanes],
  );
  const ownPerms = useMemo(
    () => (s.origin === 'subagent' ? claimPermissions(perms, s.id, items) : perms),
    [s.origin, s.id, perms, items],
  );
  const myPerms = ownPerms.filter((p) => p.sessionId === s.id || agentTitle.has(p.sessionId));
  const [shown, setShown] = useState<LaneReveal | undefined>(reveal);
  const showLane = (lane: string) => {
    pinned.unpin();
    setShown({ lane, n: Date.now() });
  };
  const spawnReqs = useSpawnRequests(s.id);
  const reported = useMemo(() => reportedChildren(items, s.id), [items, s.id]);
  const inFolder = repo?.kind === 'folder';
  const inWt = !inFolder && wtLabel(s, repoPath) !== 'main checkout';

  // Stick to the bottom while new items stream in, unless the user scrolled up.
  const pinned = useStickToBottom(s.id, [items, myPerms.length], !reveal);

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
  const send = async (text: string, images?: ComposerImage[]) => {
    pinned.pin();
    const ok = await sends.send(text, images);
    if (ok) onSent?.(text);
    return ok;
  };
  const stop = () => void actions.cancel();

  const isChild = s.origin === 'subagent';
  const signedOut = s.state === 'error' && s.statusLine === 'signed out';
  const crashed = s.state === 'error' && !signedOut;
  const controlLock = sessionControlLock(s);
  const working = isBusy(s.state);
  const placeholder = isChild
    ? `${label}’s own sub-agent: message its parent instead`
    : signedOut
      ? 'Message queued · sent after sign-in'
      : crashed
        ? 'Resume the session to continue…'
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
  const activeLogin = signedOut ? lastOf('auth-expired') : null;
  const activeRate =
    s.state === 'waiting' && s.statusLine?.startsWith('retrying') ? lastOf('rate-limited') : null;

  // Items the shared timeline does not draw itself: failure cards and hub (W4) cards.
  const renderItem = (it: ChatItem): ReactNode | undefined => {
    if (it.kind === 'hub')
      return <HubItemCard key={it.id} item={it} viewer={s} sessions={sessions} onOpenSession={onSelect} />;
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
          reloadAgents={reloadAgents}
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
    ...(working && !isChild ? [{ label: 'Stop current step', icon: 'stop', run: stop }] : []),
    ...(!working && !isChild && s.state !== 'idle'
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
    { label: 'Close session', icon: 'x', run: () => onClose(s.id) },
  ];

  // The agent and model are shown once, in the composer; the header only says where the session works.
  const meta = [inFolder ? 'folder' : wtLabel(s, repoPath)];
  return (
    <section className="panel grow ag-main rel" data-testid="chat">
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
        <div className="ag-ph-act">
          {!isChild && <AutoDelegateControl session={s} sessions={sessions} reported={reported} />}
          {!inFolder && <SessionBranch s={s} />}
          {files.n > 0 && (
            <button
              type="button"
              className="chip ag-chipbtn"
              onClick={() => review(files.paths)}
              data-testid="files-pill"
            >
              <Icon name="file" size="s" />
              <RollingNumber value={narrow ? files.n : `${files.n} file${files.n === 1 ? '' : 's'}`} />{' '}
              <span className="acc">
                <RollingNumber value={`+${files.a}`} />
              </span>
              {files.d > 0 && (
                <span className="bad-t">
                  <RollingNumber value={`−${files.d}`} />
                </span>
              )}
            </button>
          )}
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
      <div className="fill">
        <div className="ag-scroll" ref={pinned.scroller} onScroll={pinned.onScroll}>
          <div className="stream ag-stream" ref={pinned.content}>
            {items.length === 0 && s.state === 'starting' && (
              <div className="t3 sm ag-center">Starting {label}…</div>
            )}
            <Timeline
              items={items}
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
              lanes={{
                // Not before the chat is there: lanes are placed by turn, and a jump to one needs its place.
                all: loaded ? lanes : NO_LANES,
                render: (item, newest) => (
                  <AgentLanes
                    item={item}
                    lead={s.model ? agentParts(s, models ?? undefined).model : label}
                    leadItems={items}
                    perms={ownPerms}
                    newest={newest}
                    reveal={shown}
                    onOpen={onSelect}
                  />
                ),
              }}
              sends={{
                pending: sends.pending,
                failed: sends.failed,
                onRetry: sends.retry,
                onDismiss: sends.dismiss,
              }}
              tools={{
                ranUnasked: (id) => yolo.has(id),
                inWorktree: inWt,
                onRevert: (call, change) => setRevert({ call, change }),
                onOpenReview: (call) => review((call.changes ?? []).map((c) => c.path)),
                onOpenChild: onSelect,
              }}
            >
              {myPerms.map((p, i) =>
                isQuestionRequest(p) ? (
                  <QuestionCard key={p.id} req={p} provider={s.provider} keys={i === 0} />
                ) : (
                  <PermissionCard
                    key={p.id}
                    req={p}
                    provider={s.provider}
                    cwdLabel={wtLabel(s, repoPath)}
                    subagent={p.sessionId === s.id ? undefined : agentTitle.get(p.sessionId)}
                    keys={i === 0}
                    onDenyWithNote={isChild ? undefined : () => composer.current?.focus(`Tell ${label} why…`)}
                  />
                ),
              )}
              <SpawnCards requests={spawnReqs} />
            </Timeline>
          </div>
        </div>
      </div>
      <SessionLimits sessionId={s.id} />
      {aboveComposer}
      <UsageStrip
        sessionId={s.id}
        provider={s.provider}
        items={items}
        files={files.n}
        perms={ownPerms}
        onSelect={onSelect}
        onLanes={showLane}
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
        placeholder={placeholder}
        mode={s.mode}
        modePending={modePending}
        info={info}
        provider={s.provider}
        working={working && !isChild}
        disabled={!!controlLock}
        controlsLocked={controlLock}
        picker={<ModelControl s={s} info={info} lockedReason={controlLock} onStartNew={onStartNew} />}
        attach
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
      {revert && (
        <RevertModal
          s={s}
          call={revert.call}
          change={revert.change}
          onDone={() => setRevert(null)}
          label={label}
        />
      )}
    </section>
  );
}

export { YoloTag };

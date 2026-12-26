import type { ApprovalMode, ChatItem, ProviderId, SessionSummary } from '@aieditor/shared';
import { useMemo, useRef, useState } from 'react';
import { useAction } from '../../../api/action.ts';
import { useNow } from '../../../design/hooks/useNow.ts';
import { Icon } from '../../../design/Icon.tsx';
import { Empty } from '../../../design/layout.tsx';
import { Orb } from '../../../design/Orb.tsx';
import { useAgents } from '../../../domains/agents/data.ts';
import { LoginNotices } from '../../../domains/agents/LoginNotices.tsx';
import { ChatHtml } from '../../../domains/sessions/components/ChatHtml.tsx';
import { LimitCard } from '../../../domains/sessions/components/LimitCard.tsx';
import { NativeAsk } from '../../../domains/sessions/components/NativeAttention.tsx';
import { PendingSends } from '../../../domains/sessions/components/PendingSends.tsx';
import { SessionActivity } from '../../../domains/sessions/components/SessionActivity.tsx';
import { SessionLimits } from '../../../domains/sessions/components/SessionLimits.tsx';
import { SpawnCards } from '../../../domains/sessions/components/SpawnCard.tsx';
import { TaskHeader } from '../../../domains/sessions/components/TaskHeader.tsx';
import { TaskOffer, TaskUpdates } from '../../../domains/sessions/components/TaskOffer.tsx';
import { sessionControlLock } from '../../../domains/sessions/composer.ts';
import {
  useAttention,
  useLanes,
  usePermissions,
  useSend,
  useSessionActions,
  useSessions,
  useSpawnRequests,
  useTranscript,
} from '../../../domains/sessions/data.ts';
import {
  claimPermissions,
  laneBoard,
  linkAgentCalls,
  ownSubagents,
} from '../../../domains/sessions/lanes.ts';
import { cleanLine, statusText } from '../../../domains/sessions/list.ts';
import { isBusy, type PromptImage, worktreeLabel } from '../../../domains/sessions/logic.ts';
import { canTrack, taskFor, taskUpdateKey } from '../../../domains/sessions/task.ts';
import { groupTimeline, orderItems, type Part, withoutAsked } from '../../../domains/sessions/timeline.ts';
import { useUsage } from '../../../domains/usage/data.ts';
import { actionText, orbShape, usagePill } from '../../../domains/usage/statusbar.ts';
import { useApp } from '../../../state/app.tsx';
import { phoneStateDot, stateWords, turnStartedAt } from '../logic.ts';
import type { PhoneNav } from '../nav.ts';
import { BackButton } from '../PhoneHeader.tsx';
import { ModeSheet, SessionSheet, UsageSheet, YoloSheet } from '../sheets.tsx';
import { useFloatSpace } from '../useFloatSpace.ts';
import { Agents } from './Agents.tsx';
import { AskPanel } from './AskPanel.tsx';
import { Composer } from './Composer.tsx';
import { Item, StaleCard } from './items.tsx';
import { useTranscriptScroll } from './useTranscriptScroll.ts';
import './chat.css';

/** ph-chat: one session's transcript, with the composer or the request it waits for below it. */
export function PhoneChat({
  sessionId,
  showTask,
  staleReq,
  nav,
}: {
  sessionId: string;
  showTask: boolean;
  staleReq: string | null;
  nav: PhoneNav;
}) {
  const { error } = useTranscript(sessionId);
  const { list: sessions } = useSessions();
  const s = sessions.find((x) => x.id === sessionId);
  if (!error && s)
    return (
      <ChatHtml>
        <OpenChat key={s.id} showTask={showTask} s={s} sessions={sessions} staleReq={staleReq} nav={nav} />
      </ChatHtml>
    );
  return (
    <>
      <header className="phd">
        <BackButton onBack={nav.back} />
        <h1 className="ttl">Session</h1>
      </header>
      <div className="pbody">
        <Empty tone="t2">{error?.message ?? 'Loading…'}</Empty>
      </div>
    </>
  );
}

function OpenChat({
  showTask,
  s,
  sessions,
  staleReq,
  nav,
}: {
  showTask: boolean;
  s: SessionSummary;
  sessions: SessionSummary[];
  staleReq: string | null;
  nav: PhoneNav;
}) {
  const { api, repo } = useApp();
  const { items, loaded } = useTranscript(s.id);
  const { usage, settings } = useUsage();
  const spawns = useSpawnRequests(s.id);
  const perms = usePermissions();
  const { agents, byBackend } = useAgents();
  const actions = useSessionActions(s.id);
  const sends = useSend(s.id);
  const attention = useAttention(s.id);
  const [sheet, setSheet] = useState<'mode' | 'yolo' | 'usage' | 'menu' | 'track' | null>(null);
  const task = taskFor(s, sessions);
  const [expanded, setExpanded] = useState(showTask);
  const composer = useRef<{ verify: (text: string) => void }>(null);
  const openTask = () => (task ? setExpanded(true) : setSheet('track'));
  const [why, setWhy] = useState(false);
  const [handoff] = useAction(async (provider: ProviderId) => {
    const n = await api.call('hub.handoff', { sessionId: s.id, provider });
    nav.chat(n.id);
  });
  const busy = isBusy(s.state);
  const info = byBackend.get(s.backend);
  const warnPct = settings?.usageWarnPct ?? 90;
  const u =
    usage.find((x) => x.provider === s.provider && x.backend === s.backend) ??
    usage.find((x) => x.provider === s.provider);
  const limited = !!u?.limitHit;

  // Same turns, folds and agents as the desktop (domains/sessions); queued messages come after the live turn.
  const lanes = useLanes(sessions, s.id);
  const { streamRef, contentRef, onScroll, onExpand, jumpToLatest, following } = useTranscriptScroll(true);
  const floatRef = useFloatSpace();

  // A sub-agent's requests are answered here, in the chat it runs in; a sub-session's in its own chat.
  const subagents = useMemo(
    () => new Map(ownSubagents(lanes, s.id).map((x) => [x.id, x.title])),
    [lanes, s.id],
  );
  const known = useMemo(
    () => (s.origin === 'subagent' ? claimPermissions(perms, s.id, items) : perms),
    [s.origin, s.id, perms, items],
  );
  const mine = known.filter((p) => p.sessionId === s.id || subagents.has(p.sessionId));
  const ask = mine[0];
  // The phone shows one card at a time. Leave all other commands and edit diffs in the transcript.
  const shown = why ? undefined : ask;
  const { main, pending } = useMemo(
    () => orderItems(withoutAsked(linkAgentCalls(items, lanes), shown ? [shown] : [])),
    [items, lanes, shown],
  );
  const blocks = useMemo(() => groupTimeline(main), [main]);
  const now = useNow(60_000, lanes.length > 0);
  // Not before the chat is there: which agents are the newest depends on its turns.
  const board = useMemo(
    () =>
      loaded ? laneBoard(items, lanes, new Set(known.map((p) => p.sessionId)), undefined, now) : undefined,
    [loaded, items, lanes, known, now],
  );
  const stale = !!staleReq && !perms.some((p) => p.id === staleReq);
  const parent = s.parentId ? sessions.find((x) => x.id === s.parentId) : undefined;
  const lock = sessionControlLock(s);
  const stop = () => void actions.cancel();

  const send = async (text: string, images: PromptImage[]) => {
    setWhy(false);
    jumpToLatest();
    return sends.send(text, images);
  };
  const setMode = async (mode: ApprovalMode, confirmYolo = false) => {
    if (await actions.setMode(mode, { confirmYolo })) setSheet(null);
  };
  const one = (it: ChatItem) => <Item key={it.id} it={it} nav={nav} sessionId={s.id} />;
  const part = (p: Part) =>
    p.t === 'item' ? (
      one(p.item)
    ) : (
      <SessionActivity
        key={p.id}
        items={p.items}
        viewer={s.id}
        sessions={sessions}
        render={one}
        openChat={(id) => nav.chat(id)}
      />
    );

  return (
    <>
      <header className="phd">
        <BackButton onBack={nav.back} />
        <div className="grow min0">
          <h1 className="ttl">{s.title}</h1>
          <StateLine s={s} parent={parent} items={items} limited={limited} asks={mine.length > 0} />
        </div>
        <button
          type="button"
          className="pround quiet"
          onClick={() => setSheet('menu')}
          aria-label="More"
          data-testid="ph-more"
        >
          <Icon name="more" size="l" />
        </button>
      </header>
      <TaskHeader
        expanded={expanded}
        setExpanded={setExpanded}
        onAsk={ask && !why ? undefined : (text) => composer.current?.verify(text)}
        key={s.id}
        phone
        session={s}
        task={task}
        sessions={sessions}
        creating={sheet === 'track'}
        onCancel={() => setSheet(null)}
        onOpen={(id) => nav.chat(id)}
        onContinue={jumpToLatest}
      />
      <SessionLimits sessionId={s.id} />
      <div className="pbody">
        <div className="pstream" ref={streamRef} onScroll={onScroll} data-testid="ph-chat">
          <div className="ptranscript" ref={contentRef} onClickCapture={onExpand}>
            {blocks.map((b) => (b.t === 'user' ? one(b.item) : b.parts.map(part)))}
            {pending.map(one)}
            <PendingSends
              phone
              pending={sends.pending}
              failed={sends.failed}
              onRetry={sends.retry}
              onDismiss={sends.dismiss}
            />
            {stale && <StaleCard />}
            <TaskUpdates key={s.id} updateKey={taskUpdateKey(items, sends.pending)} task={task} />
            <TaskOffer session={s} task={task} phone />
            {spawns.length > 0 && <SpawnCards requests={spawns} phone />}
            {s.backend === 'claude-native' && (
              <NativeAsk attention={attention} workingPath={s.worktreePath} onCancelQueued={stop} inChat />
            )}
            {limited && u && <LimitCard s={s} usage={u} onHandoff={(p) => void handoff(p)} />}
            {busy && !ask && <Working s={s} items={items} />}
          </div>
        </div>
        {!following && (
          <button type="button" className="pjump" onClick={jumpToLatest}>
            <Icon name="cd" size="s" />
            Jump to latest
          </button>
        )}
      </div>
      {ask && !why ? (
        <>
          {board && (
            <Agents key={board.id} board={board} perms={known} tight={!!ask} onOpen={(id) => nav.chat(id)} />
          )}
          {s.state === 'login-needed' && <LoginNotices provider={s.provider} />}
          <AskPanel
            key={ask.id}
            req={ask}
            more={mine.length - 1}
            provider={s.provider}
            subagent={subagents.get(ask.sessionId)}
            onDeniedWithNote={() => setWhy(true)}
          />
        </>
      ) : (
        // The stack floats over the transcript, which scrolls behind it and is kept clear of it.
        <div className="pfloat" ref={floatRef}>
          {board && (
            <Agents key={board.id} board={board} perms={known} tight={!!ask} onOpen={(id) => nav.chat(id)} />
          )}
          {s.state === 'login-needed' && <LoginNotices provider={s.provider} />}
          <Composer
            controller={composer}
            onTask={canTrack(s) && settings?.prompts.taskCommand.enabled !== false ? openTask : undefined}
            task={task}
            s={s}
            info={info}
            lock={lock}
            limited={limited}
            why={why}
            onSend={send}
            onStop={stop}
            onMode={() => setSheet('mode')}
            onStartNew={nav.newSession}
          >
            {ask && (
              // The agent asked its next question before the user could say why they denied the last one.
              <button
                type="button"
                className="pchip warn"
                onClick={() => setWhy(false)}
                data-testid="ph-back-to-ask"
              >
                {mine.length === 1 ? 'Next request' : `${mine.length} more requests`}
              </button>
            )}
            <UsageChip text={usagePill(u, warnPct, new Date())} onOpen={() => setSheet('usage')} />
          </Composer>
        </div>
      )}
      {sheet === 'menu' && (
        <SessionSheet
          s={s}
          parent={parent}
          where={worktreeLabel(s.worktreePath, repo?.path)}
          onParent={() => {
            setSheet(null);
            if (parent) nav.chat(parent.id);
          }}
          onUsage={() => setSheet('usage')}
          task={task}
          onTrack={canTrack(s) && !task ? () => setSheet('track') : undefined}
          onStop={
            busy && !lock
              ? () => {
                  setSheet(null);
                  stop();
                }
              : undefined
          }
          onClose={() => setSheet(null)}
          onArchived={nav.back}
        />
      )}
      {sheet === 'mode' && (
        <ModeSheet
          mode={s.mode}
          provider={s.provider}
          info={info}
          scope="This session"
          note={
            s.backend === 'claude-native'
              ? 'Claude runs on your computer. You can answer its prompts here in chat.'
              : undefined
          }
          onPick={(m) => (m === 'yolo' ? setSheet('yolo') : void setMode(m))}
          onClose={() => setSheet(null)}
        />
      )}
      {sheet === 'yolo' && (
        <YoloSheet
          provider={s.provider}
          title={s.title}
          onConfirm={() => void setMode('yolo', true)}
          onCancel={() => setSheet('mode')}
        />
      )}
      {sheet === 'usage' && (
        <UsageSheet
          usage={usage}
          agents={agents}
          activeProvider={s.provider}
          sessionId={s.id}
          warnPct={warnPct}
          onClose={() => setSheet(null)}
        />
      )}
    </>
  );
}

/** Under the title: "Working for 4m", "Waiting for you", or what the sessions page says. */
function StateLine({
  s,
  parent,
  items,
  limited,
  asks,
}: {
  s: SessionSummary;
  parent: SessionSummary | undefined;
  items: ChatItem[];
  limited: boolean;
  asks: boolean;
}) {
  const working = (s.state === 'running' || s.state === 'starting') && !asks && !limited;
  const now = useNow(1000, working);
  const since = working ? turnStartedAt(items) : undefined;
  const text = limited
    ? 'Paused: plan limit reached'
    : asks || s.state === 'waiting'
      ? 'Waiting for you'
      : working && s.statusLine !== 'stopping'
        ? since === undefined
          ? 'Working'
          : `Working for ${shortTime(now - since)}`
        : stateWords(statusText(s, false, parent).text);
  return (
    <div className="pstate" role="status">
      <span
        className={`dot ${limited ? 'err' : s.archived ? 'idle' : phoneStateDot(s.state, asks)}`}
        aria-hidden="true"
      />
      <span className="ell">{text}</span>
    </div>
  );
}

const shortTime = (ms: number): string => {
  const sec = Math.max(0, Math.floor(ms / 1000));
  if (sec < 60) return `${sec}s`;
  return sec < 3600
    ? `${Math.floor(sec / 60)}m`
    : `${Math.floor(sec / 3600)}h ${Math.floor((sec % 3600) / 60)}m`;
};

/** What the agent does right now, at the end of the transcript; a running step already says it itself. */
function Working({ s, items }: { s: SessionSummary; items: ChatItem[] }) {
  const last = items.at(-1);
  const shown =
    items.some((it) => it.kind === 'tool' && it.toolCall.status === 'running') ||
    (last?.kind === 'agent' && last.streaming);
  if (shown) return null;
  const line = actionText(s, items);
  return (
    <div className="pworking">
      <Orb shape={orbShape({ kind: 'working', text: '' }, items, s.statusLine)} />
      <span className="ell">{line ? cleanLine(line) : 'Working…'}</span>
    </div>
  );
}

/** Only once the plan runs low (from the configured warning or a hit limit): the number is always in "more". */
function UsageChip({
  text: { text, tone },
  onOpen,
}: {
  text: ReturnType<typeof usagePill>;
  onOpen: () => void;
}) {
  // The chip is for a plan that runs low, not for every amber meter: only the red tone brings it up.
  if (tone !== 'bad') return null;
  return (
    <button
      type="button"
      className={`pchip ${tone}`}
      onClick={onOpen}
      aria-label={`Plan usage: ${text}`}
      data-testid="ph-usage-strip"
    >
      <Icon name="bolt" size="s" />
      {text}
    </button>
  );
}

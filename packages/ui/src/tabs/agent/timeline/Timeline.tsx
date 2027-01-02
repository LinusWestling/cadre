import type { ChatItem, FileChange, ProviderId, SessionSummary, ToolCall } from '@aieditor/shared';
import { Fragment, type ReactNode, useMemo } from 'react';
import { Avatar, Icon } from '../../../design/Icon.tsx';
import { RollingNumber } from '../../../design/RollingNumber.tsx';
import { AgentMessage } from '../../../domains/sessions/components/AgentMessage.tsx';
import { ChatImages } from '../../../domains/sessions/components/ChatImages.tsx';
import { Markdown } from '../../../domains/sessions/components/Markdown.tsx';
import { MessageBubble } from '../../../domains/sessions/components/MessageBubble.tsx';
import { PendingSends } from '../../../domains/sessions/components/PendingSends.tsx';
import { SessionActivity } from '../../../domains/sessions/components/SessionActivity.tsx';
import { UserMessageStatus } from '../../../domains/sessions/components/UserMessageStatus.tsx';
import { UserMessageText } from '../../../domains/sessions/components/UserMessageText.tsx';
import type { FailedDraft, FailedSend, PendingSend } from '../../../domains/sessions/logic.ts';
import { skillNames } from '../../../domains/sessions/slash.ts';
import {
  groupTimeline,
  orderItems,
  type Part,
  timeLabel,
  type UserItem,
} from '../../../domains/sessions/timeline.ts';
import type { Inspection } from '../InlineReview.tsx';
import { orderedExcerpt } from '../mapActivity.ts';
import { useSkills } from '../SlashMenu.tsx';
import { ToolCard } from '../ToolCard.tsx';
import { useHistory } from './history.ts';

/** Who speaks in the agent turns. */
export interface TimelineAgent {
  provider: ProviderId;
  /** "Claude Code" */
  label: string;
  /** Model label for the turn header ("Opus 5.5"); omitted when the CLI default is used. */
  model?: string | undefined;
  /** Label for a model id an agent item reports (per-turn model after a switch). */
  modelLabel?: (id: string) => string;
}

/** Tool card actions. All optional: a read-only timeline (a transcript viewer, W3's native view) omits them. */
export interface TimelineToolActions {
  inWorktree?: boolean;
  onInspect?: (i: Inspection) => void;
  onRevert?: (call: ToolCall, change: FileChange) => void;
  onOpenReview?: (call: ToolCall) => void;
  onOpenChild?: (sessionId: string) => void;
}

/**
 * The chat timeline (shared by ACP sessions, sub-agents and W3's Claude native view). Feed it the plain
 * `ChatItem[]` event list; it groups turns, renders Markdown, folds finished work and shows a streaming
 * indicator. Items it should not render itself (failure cards, hub cards) go through `renderItem`.
 */
export function Timeline({
  locate,
  target,
  items,
  agent,
  rel = (s) => s,
  working = false,
  renderItem,
  tools = {},
  waitingForTrust,
  onUnsent,
  sessionId,
  sessions = [],
  sends,
  children,
}: {
  target?: string | undefined;
  locate?: ((item: string) => void) | undefined;
  items: ChatItem[];
  agent: TimelineAgent;
  /** Display rewrite for paths (see `makeRel`). */
  rel?: (s: string) => string;
  /** Show the streaming indicator on the newest turn while the agent is busy. */
  working?: boolean;
  /** Return a node to replace the default rendering of an item, or undefined to keep it. */
  renderItem?: (it: ChatItem) => ReactNode | undefined;
  tools?: TimelineToolActions;
  waitingForTrust?: boolean | undefined;
  /** Send or drop a message that never reached the agent. */
  onUnsent?: (itemId: string, action: 'send' | 'discard') => void;
  /** The session the items belong to: needed to show attached images. */
  sessionId?: string;
  sessions?: SessionSummary[];
  /** Messages this client sent that are not in the transcript yet (pending) or failed to send. */
  sends?: {
    pending: PendingSend[];
    failed: FailedSend[];
    draftOf?: (id: string) => FailedDraft;
    onRetry: (id: string) => void;
    onDismiss: (id: string) => void;
    measuredLift?: boolean;
  };
  /** Rendered after the last turn (permission cards, spawn requests). */
  children?: ReactNode;
}) {
  const skills = useSkills();
  const knownSkills = useMemo(() => skillNames(skills, agent.provider), [skills, agent.provider]);
  const ordered = useMemo(() => orderItems(items), [items]);
  const { main, pending } = ordered;
  const available = !!locate;
  const recent = useMemo(
    () => new Set(available ? orderedExcerpt(ordered).map((i) => i.id) : []),
    [available, ordered],
  );
  const blocks = useMemo(() => groupTimeline(main), [main]);
  const { timeline, offset } = useHistory(blocks.length, target);
  // "Working · 5m 52s" lives in the status bar above the composer, not in the chat.

  const one = (it: ChatItem): ReactNode => {
    const custom = renderItem?.(it);
    if (custom !== undefined) return custom;
    return (
      <DefaultItem
        key={it.id}
        it={it}
        rel={rel}
        tools={tools}
        knownSkills={knownSkills}
        sessionId={sessionId}
      />
    );
  };
  const part = (p: Part): ReactNode =>
    p.t === 'item' ? (
      one(p.item)
    ) : (
      <SessionActivity
        key={p.id}
        items={p.items}
        viewer={sessionId}
        sessions={sessions}
        render={one}
        openChat={tools.onOpenChild}
      />
    );

  return (
    <div ref={timeline} className="ag-tl" data-testid="timeline">
      {(offset ? blocks.slice(offset) : blocks).map((b) =>
        b.t === 'user' ? (
          <UserBubble key={b.item.id} item={b.item} sessionId={sessionId} knownSkills={knownSkills} />
        ) : (
          <section key={b.id} className="ag-turn" data-testid="turn">
            <TurnHeader
              agent={b.model ? { ...agent, model: agent.modelLabel?.(b.model) ?? b.model } : agent}
              at={b.at}
              live={b.last && working}
              locate={locate}
              parts={b.parts}
              recent={recent}
            />
            <div className="ag-turn-bd">
              {b.parts.map((p) => (
                <Fragment key={p.t === 'item' ? p.item.id : p.id}>
                  {target &&
                    (p.t === 'item' ? p.item.id === target : p.items.some((i) => i.id === target)) && (
                      <span hidden data-map-target />
                    )}
                  {part(p)}
                </Fragment>
              ))}
            </div>
          </section>
        ),
      )}
      {pending.map((u) => (
        <UserBubble
          key={u.id}
          item={u}
          waitingForTrust={waitingForTrust}
          sessionId={sessionId}
          knownSkills={knownSkills}
          onUnsent={onUnsent}
        />
      ))}
      {sends && <PendingSends {...sends} knownSkills={knownSkills} />}
      {children}
    </div>
  );
}

function UserBubble({
  item,
  waitingForTrust,
  knownSkills,
  sessionId,
  onUnsent,
}: {
  item: UserItem;
  waitingForTrust?: boolean | undefined;
  knownSkills: ReadonlySet<string>;
  sessionId?: string | undefined;
  onUnsent?: ((itemId: string, action: 'send' | 'discard') => void) | undefined;
}) {
  const t = timeLabel(item.at);
  const d = item.delivery;
  return (
    <div className={`ag-user${d === 'queued' || d === 'not-sent' ? ` ${d}` : ''}`} data-testid="msg-user">
      {sessionId && item.images?.length ? <ChatImages sessionId={sessionId} images={item.images} /> : null}
      <MessageBubble
        copy={{ label: 'Copy message', text: item.text }}
        className="ag-bubble me"
        title={t.full}
        data-client-send-id={item.clientSendId}
        data-user-item-id={item.id}
      >
        <UserMessageText text={item.text} knownSkills={knownSkills} />
      </MessageBubble>
      <div className="row">
        {d === 'queued' || d === 'unconfirmed' || d === 'not-sent' ? (
          <UserMessageStatus
            waitingForTrust={waitingForTrust}
            itemId={item.id}
            delivery={d}
            queueUntil={item.queueUntil}
            onUnsent={onUnsent}
          />
        ) : (
          <span className="ag-ts">
            {item.source === 'device' ? 'from phone · ' : ''}
            {t.short}
          </span>
        )}
      </div>
    </div>
  );
}

function TurnHeader({
  agent,
  at,
  live,
  locate,
  parts,
  recent,
}: {
  agent: TimelineAgent;
  at: string;
  live: boolean;
  locate: ((item: string) => void) | undefined;
  parts: Part[];
  recent: Set<string>;
}) {
  const part =
    locate && parts.find((p) => p.t === 'item' && p.item.kind === 'agent' && recent.has(p.item.id));
  const t = timeLabel(at);
  return (
    <div className="ag-turn-h">
      <Avatar provider={agent.provider} size="s" />
      <b className="sm">{agent.label}</b>
      {agent.model && <span className="t3 xs ell">{agent.model}</span>}
      {live && <span className="dot run" title="Working" />}
      {locate && part?.t === 'item' && (
        <button
          type="button"
          className="bare am-locate"
          title="Locate on agent map"
          aria-label="Locate on agent map"
          onClick={() => locate(part.item.id)}
        >
          <Icon name="hub" size="s" />
        </button>
      )}
      <span className="ag-ts" title={t.full}>
        {t.short}
      </span>
    </div>
  );
}

/** Default rendering for each item kind. */
function DefaultItem({
  it,
  rel,
  tools,
  knownSkills,
  sessionId,
}: {
  it: ChatItem;
  sessionId?: string | undefined;
  rel: (s: string) => string;
  tools: TimelineToolActions;
  knownSkills: ReadonlySet<string>;
}) {
  switch (it.kind) {
    case 'user':
      return <UserBubble item={it} knownSkills={knownSkills} />;
    case 'agent':
      return (
        <MessageBubble
          copy={it.streaming ? undefined : { label: 'Copy reply', text: it.text }}
          className="ag-bubble ag-agent"
          data-testid="msg-agent"
          title={timeLabel(it.at).full}
        >
          <AgentMessage item={it} rel={rel} sessionId={sessionId} />
          {it.streaming && <span className="caret" />}
        </MessageBubble>
      );
    case 'thought':
      return (
        <details className="ag-thought t3 sm">
          <summary>
            <Icon name="spark" size="s" />
            <span className="ell">{it.text.split('\n')[0]}</span>
          </summary>
          <div className="ag-thought-bd">{it.text}</div>
        </details>
      );
    case 'plan':
      return (
        <div className="tc" data-testid="plan-card">
          <div className="h">
            <span className="kind">
              <Icon name="layers" />
              plan
            </span>
            <span className="sp" />
            <span className="meta">
              <RollingNumber
                value={`${it.entries.filter((e) => e.status === 'completed').length}/${it.entries.length}`}
              />
            </span>
          </div>
          <div className="bd stack gap-1">
            {it.entries.map((e, j) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: plan entries have no ids
              <div key={j} className="row sm ag-plan-row">
                <span
                  className={`chk${e.status === 'completed' ? ' on' : e.status === 'in_progress' ? ' part' : ''}`}
                />
                <span className={e.status === 'completed' ? 't3' : ''}>{rel(e.content)}</span>
              </div>
            ))}
          </div>
        </div>
      );
    case 'tool':
      return (
        <ToolCard
          onInspect={tools.onInspect}
          call={it.toolCall}
          rel={rel}
          inWorktree={tools.inWorktree ?? false}
          {...(tools.onRevert ? { onRevert: tools.onRevert } : {})}
          {...(tools.onOpenReview ? { onOpenReview: () => tools.onOpenReview?.(it.toolCall) } : {})}
          {...(tools.onOpenChild ? { onOpenChild: tools.onOpenChild } : {})}
        />
      );
    case 'hub':
      return null; // SessionActivity owns quoted text.
    case 'system':
      if (it.code === 'claude-side-answer') {
        return (
          <blockquote className="ag-bubble ag-hubq t2 sm">
            <span className="cap">Side answer</span>
            <Markdown text={it.text} rel={rel} sessionId={sessionId} />
          </blockquote>
        );
      }
      return (
        <div
          className={`row xs ag-center ag-sys ${it.level === 'error' ? 'bad-t' : it.level === 'warn' ? 'warn-t' : 't3'}`}
          title={timeLabel(it.at).full}
        >
          {it.level !== 'info' && <Icon name="warn" size="s" />}
          <span className="ag-wrap">{rel(it.text)}</span>
        </div>
      );
  }
}

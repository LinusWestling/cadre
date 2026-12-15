import type { ChatItem, FileChange, ProviderId, ToolCall } from '@aieditor/shared';
import { Fragment, type ReactNode, useMemo, useState } from 'react';
import { Avatar, Icon } from '../../../design/Icon.tsx';
import { RollingNumber } from '../../../design/RollingNumber.tsx';
import { ChatImages } from '../../../domains/sessions/components/ChatImages.tsx';
import { Markdown } from '../../../domains/sessions/components/Markdown.tsx';
import { PendingSends } from '../../../domains/sessions/components/PendingSends.tsx';
import { UserMessageStatus } from '../../../domains/sessions/components/UserMessageStatus.tsx';
import { UserMessageText } from '../../../domains/sessions/components/UserMessageText.tsx';
import type { LaneSession, LanesItem } from '../../../domains/sessions/lanes.ts';
import { withLanes } from '../../../domains/sessions/lanes.ts';
import type { FailedSend, PendingSend } from '../../../domains/sessions/logic.ts';
import { skillNames } from '../../../domains/sessions/slash.ts';
import {
  foldSummary,
  groupTimeline,
  orderItems,
  type Part,
  timeLabel,
  type UserItem,
} from '../../../domains/sessions/timeline.ts';
import { useSkills } from '../SlashMenu.tsx';
import { ToolCard } from '../ToolCard.tsx';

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
  ranUnasked?: (toolCallId: string) => boolean;
  inWorktree?: boolean;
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
  items,
  agent,
  rel = (s) => s,
  working = false,
  renderItem,
  lanes,
  tools = {},
  onUnsent,
  sessionId,
  sends,
  children,
}: {
  items: ChatItem[];
  agent: TimelineAgent;
  /** Display rewrite for paths (see `makeRel`). */
  rel?: (s: string) => string;
  /** The agent is busy: the newest turn is live (streaming indicator, no folding of its text). */
  working?: boolean;
  /** Return a node to replace the default rendering of an item, or undefined to keep it. */
  renderItem?: (it: ChatItem) => ReactNode | undefined;
  /** The session's sub-agents, drawn per turn where they started. */
  lanes?: {
    all: LaneSession[];
    render: (item: LanesItem, newest: boolean) => ReactNode;
  };
  tools?: TimelineToolActions;
  /** Send or drop a message that never reached the agent (shown as "Not sent · Send · Discard"). */
  onUnsent?: (itemId: string, action: 'send' | 'discard') => void;
  /** The session the items belong to: needed to show attached images. */
  sessionId?: string;
  /** Messages this client sent that are not in the transcript yet (pending) or failed to send. */
  sends?: {
    pending: PendingSend[];
    failed: FailedSend[];
    onRetry: (id: string) => void;
    onDismiss: (id: string) => void;
  };
  /** Rendered after the last turn (permission cards, spawn requests). */
  children?: ReactNode;
}) {
  const skills = useSkills();
  const knownSkills = useMemo(() => skillNames(skills, agent.provider), [skills, agent.provider]);
  const { main, pending } = useMemo(() => orderItems(items), [items]);
  const subagents = lanes?.all;
  const entries = useMemo(() => withLanes(main, subagents ?? []), [main, subagents]);
  const blocks = useMemo(() => groupTimeline(entries, working), [entries, working]);
  const newestLanes = entries.findLast((it) => it.kind === 'lanes')?.id;
  const [open, setOpen] = useState<Set<string>>(() => new Set());
  const toggle = (id: string) =>
    setOpen((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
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
    ) : p.t === 'lanes' ? (
      <Fragment key={p.item.id}>{lanes?.render(p.item, p.item.id === newestLanes)}</Fragment>
    ) : (
      <Fold key={p.id} part={p} open={open.has(p.id)} onToggle={() => toggle(p.id)}>
        {p.items.map(one)}
      </Fold>
    );

  return (
    <div className="ag-tl" data-testid="timeline">
      {blocks.map((b) =>
        b.t === 'user' ? (
          <UserBubble key={b.item.id} item={b.item} sessionId={sessionId} knownSkills={knownSkills} />
        ) : (
          <section key={b.id} className="ag-turn" data-testid="turn">
            <TurnHeader
              agent={b.model ? { ...agent, model: agent.modelLabel?.(b.model) ?? b.model } : agent}
              at={b.at}
              live={b.last && working}
            />
            <div className="ag-turn-bd">{b.parts.map(part)}</div>
          </section>
        ),
      )}
      {pending.map((u) => (
        <UserBubble key={u.id} item={u} sessionId={sessionId} knownSkills={knownSkills} onUnsent={onUnsent} />
      ))}
      {sends && <PendingSends {...sends} knownSkills={knownSkills} />}
      {children}
    </div>
  );
}

function UserBubble({
  item,
  knownSkills,
  sessionId,
  onUnsent,
}: {
  item: UserItem;
  knownSkills: ReadonlySet<string>;
  sessionId?: string | undefined;
  onUnsent?: ((itemId: string, action: 'send' | 'discard') => void) | undefined;
}) {
  const t = timeLabel(item.at);
  const d = item.delivery;
  return (
    <div className={`ag-user${d === 'queued' || d === 'not-sent' ? ` ${d}` : ''}`} data-testid="msg-user">
      {sessionId && item.images?.length ? <ChatImages sessionId={sessionId} images={item.images} /> : null}
      <div className="ag-bubble me" title={t.full}>
        <UserMessageText text={item.text} knownSkills={knownSkills} />
      </div>
      {d === 'queued' || d === 'unconfirmed' || d === 'not-sent' ? (
        <UserMessageStatus itemId={item.id} delivery={d} onUnsent={onUnsent} />
      ) : (
        <span className="ag-ts">
          {item.source === 'device' ? 'from phone · ' : ''}
          {t.short}
        </span>
      )}
    </div>
  );
}

function TurnHeader({ agent, at, live }: { agent: TimelineAgent; at: string; live: boolean }) {
  const t = timeLabel(at);
  return (
    <div className="ag-turn-h">
      <Avatar provider={agent.provider} size="s" />
      <b className="sm">{agent.label}</b>
      {agent.model && <span className="t3 xs ell">{agent.model}</span>}
      {live && <span className="dot run" title="Working" />}
      <span className="ag-ts" title={t.full}>
        {t.short}
      </span>
    </div>
  );
}

function Fold({
  part,
  open,
  onToggle,
  children,
}: {
  part: Extract<Part, { t: 'fold' }>;
  open: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  const sum = foldSummary(part.calls);
  return (
    <div className={`ag-fold${open ? ' open' : ''}`} data-testid="fold">
      <button type="button" className="ag-fold-h" aria-expanded={open} onClick={onToggle}>
        <Icon name={open ? 'cd' : 'cr'} size="s" />
        <span className="ag-fold-t">
          <b>Finished</b> · {sum.text}
          {sum.failed > 0 && <span className="bad-t"> · {sum.failed} failed</span>}
          {sum.stopped > 0 && <span className="warn-t"> · {sum.stopped} stopped</span>}
        </span>
      </button>
      {open && <div className="ag-fold-bd">{children}</div>}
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
        <div className="ag-bubble ag-agent" data-testid="msg-agent" title={timeLabel(it.at).full}>
          <Markdown text={it.text} rel={rel} sessionId={sessionId} />
          {it.streaming && <span className="caret" />}
        </div>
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
          call={it.toolCall}
          rel={rel}
          ranUnasked={tools.ranUnasked?.(it.toolCall.id) ?? false}
          inWorktree={tools.inWorktree ?? false}
          {...(tools.onRevert ? { onRevert: tools.onRevert } : {})}
          {...(tools.onOpenReview ? { onOpenReview: () => tools.onOpenReview?.(it.toolCall) } : {})}
          {...(tools.onOpenChild ? { onOpenChild: tools.onOpenChild } : {})}
        />
      );
    case 'hub':
      return (
        <blockquote className="ag-bubble ag-hubq t2 sm">
          <span className="cap">{it.direction}</span>
          <div className="ag-wrap">{it.text}</div>
        </blockquote>
      );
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

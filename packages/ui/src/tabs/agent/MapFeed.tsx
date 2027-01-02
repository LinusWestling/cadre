import type { ChatItem, PermissionRequest, SessionSummary } from '@aieditor/shared';
import { memo, type ReactNode, useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Icon } from '../../design/Icon.tsx';
import { reducedMotion, settle } from '../../design/motion.ts';
import {
  PermissionButtons,
  usePermissionAnswer,
} from '../../domains/sessions/components/PermissionButtons.tsx';
import type { PendingSend } from '../../domains/sessions/logic.ts';
import { isQuestionRequest, requestReason } from '../../domains/sessions/logic.ts';
import { timeLabel } from '../../domains/sessions/timeline.ts';
import { useFeedMotion } from './feedMotion.ts';
import {
  type Activity,
  type ActivityRow,
  type FeedCall,
  feedGroups,
  toolExcerpt,
  words,
} from './mapActivity.ts';

export type FeedTarget = { kind: 'ask' | 'item' | 'send'; id: string };
export type OpenTranscript = (id: string, item?: string) => void;

function Decision({ req, open }: { req: PermissionRequest; open: OpenTranscript }) {
  const state = usePermissionAnswer(req, true);
  const { command, cwd, paths, url, tool } = req.detail;
  const inline = !isQuestionRequest(req) && !req.limitRaise && tool !== 'switch_mode';
  const detail = [command, cwd, url, ...(paths ?? []), requestReason(req)].filter(
    (v) => v && v !== req.title,
  );
  return (
    <div className="am-request">
      <b>
        <Icon name="lock" size="s" />
        {req.title}
      </b>
      {detail.length > 0 && <pre>{detail.join('\n')}</pre>}
      {inline ? (
        <PermissionButtons req={req} state={state} layout="stack" />
      ) : (
        <button type="button" className="btn" onClick={() => open(req.sessionId)}>
          Review in Chat <Icon name="cr" />
        </button>
      )}
    </div>
  );
}

function Calls({ calls, open, session }: { calls: FeedCall[]; open: OpenTranscript; session: string }) {
  const commands = calls.every((c) => c.tool.kind === 'execute');
  const label = commands ? 'command' : 'tool call';
  const single = calls.length === 1 ? calls[0]?.tool : undefined;
  const states = ['Failed', 'Waiting', 'Running', 'Queued', 'Cancelled'].filter((s) =>
    calls.some((c) => c.status === s),
  );
  return (
    <details className="am-tool">
      <summary>
        <Icon name={single?.changes?.length ? 'file' : 'term'} size="s" />
        <span className="ell">
          {calls.length} {label}
          {calls.length === 1 ? '' : 's'}
        </span>
        {states.slice(0, 2).map((state) => (
          <span key={state} className="am-tool-state" data-state={state}>
            · {state}
          </span>
        ))}
        <Icon name="cr" size="s" />
      </summary>
      {calls.map(({ id, tool, status }) => (
        <div className="am-call" key={id}>
          <button type="button" className="bare" onClick={() => open(session, id)}>
            Open in Chat <Icon name="ext" size="s" />
          </button>
          <span className="am-tool-state" data-state={status}>
            {status}
          </span>
          <pre>{toolExcerpt(tool)}</pre>
        </div>
      ))}
    </details>
  );
}

function Content({ item }: { item: ChatItem }) {
  const text = words(item);
  const content =
    text.length > 280 ? (
      <details>
        <summary>{text.slice(0, 220)}…</summary>
        {text.slice(220)}
      </details>
    ) : (
      text
    );
  return item.kind === 'hub' ? (
    <blockquote>
      Agent {item.direction} · {content}
    </blockquote>
  ) : (
    content
  );
}

const Entry = memo(function Entry({
  session,
  item,
  name,
  calls,
  visual,
  request,
  lead,
  tone,
  open,
}: {
  session: SessionSummary;
  item?: ChatItem;
  name: string;
  calls?: FeedCall[];
  visual?: Activity | undefined;
  request?: PermissionRequest;
  lead: boolean;
  tone: string;
  open: OpenTranscript;
}) {
  const time = timeLabel(item?.at ?? request?.createdAt ?? session.updatedAt);
  const user = item?.kind === 'user';
  return (
    <div
      className={`am-entry ${tone}`}
      data-activity={visual}
      data-at={item?.at}
      data-owner={session.id}
      data-item={item?.id}
      data-ask={request?.id}
      data-send={lead && item?.kind === 'user' ? item.clientSendId : undefined}
    >
      <span className="am-avatar">
        <Icon
          name={user ? 'user' : request ? 'lock' : lead ? 'agent' : visual === 'Running' ? 'term' : 'layers'}
          size="s"
        />
      </span>
      <button
        type="button"
        className="bare am-jump"
        title={`Open ${name} in Chat`}
        onClick={() => open(session.id, item?.id)}
      >
        <b className="ell">{user ? (lead ? 'You' : `You · ${name}`) : name}</b>
        <span className="am-new" aria-hidden="true">
          New
        </span>
        <time title={time.full}>{time.short}</time>
        <Icon name="ext" size="s" />
      </button>
      {item && item.kind !== 'tool' && <Content item={item} />}
      {calls?.length ? <Calls calls={calls} session={session.id} open={open} /> : null}
      {request && <Decision req={request} open={open} />}
    </div>
  );
});

export function MapFeed({
  active,
  agents,
  name,
  visual,
  events,
  requests,
  filter,
  choose,
  open,
  attention,
  tones,
  unseen,
  extra,
  limited,
  failed,
}: {
  active: boolean;
  agents: SessionSummary[];
  name: (s: SessionSummary) => string;
  visual: (id: string) => Activity | undefined;
  events: ActivityRow[];
  requests: PermissionRequest[];
  filter: string;
  choose: (id: string) => void;
  open: OpenTranscript;
  attention: FeedTarget | undefined;
  tones: Map<string, string>;
  unseen: Map<string, number>;
  extra: ReactNode;
  limited: boolean;
  failed: boolean;
}) {
  const groups = useMemo(() => feedGroups(events), [events]);
  const scroller = useRef<HTMLDivElement>(null);
  const [following, follow] = useState(true);
  const lead = agents[0]?.id;
  const current = agents.find((a) => a.id === filter);
  const motion = useFeedMotion(
    { scroller, following, onScroll: (e) => follow(e.currentTarget.scrollTop < 1) },
    active,
  );
  const pin = useCallback(() => {
    if (scroller.current) scroller.current.scrollTop = 0;
    follow(true);
  }, []);
  const last = useRef<FeedTarget | undefined>(undefined);
  useLayoutEffect(() => {
    if (!attention || attention === last.current) return;
    const target = motion.flow.current?.querySelector(
      `[data-${attention.kind}="${CSS.escape(attention.id)}"]`,
    );
    if (!target) return;
    motion.cancel();
    last.current = attention;
    if (attention.kind === 'send') pin();
    else if (scroller.current) {
      const el = scroller.current;
      el.scrollTop += target.getBoundingClientRect().top - el.getBoundingClientRect().top - 32;
      follow(el.scrollTop < 1);
      if (!reducedMotion())
        target.animate?.([{ backgroundColor: 'var(--sel)' }, { backgroundColor: 'transparent' }], {
          duration: 900,
        });
    }
    if (attention.kind === 'send' && !reducedMotion())
      target.animate?.(
        [
          { opacity: 0.15, transform: 'translateY(30px) scale(.96)' },
          { opacity: 1, transform: 'none' },
        ],
        { duration: 340, easing: settle },
      );
  }, [attention, motion, pin]);
  const count = Array.from(unseen.values()).reduce((a, b) => a + b, 0);
  return (
    <aside className="am-feed" aria-label="Agent activity">
      <div className="am-feed-head">
        <b>Activity</b>
        <select aria-label="Follow agent" value={filter} onChange={(e) => choose(e.target.value)}>
          <option value="">All agents{count ? ` · ${count} new` : ''}</option>
          {agents.map((s) => (
            <option key={s.id} value={s.id}>
              {name(s)}
              {unseen.get(s.id) ? ` · ${unseen.get(s.id)} new` : ''}
            </option>
          ))}
        </select>
      </div>
      {current && (
        <button type="button" className="bare am-open" onClick={() => open(current.id)}>
          <span className="ell">Open {filter === lead ? 'lead' : name(current)} transcript</span>
          <Icon name="ext" size="s" />
        </button>
      )}
      <div className="fill rel">
        <div className="ag-scroll" ref={scroller} onScroll={motion.onScroll}>
          <div className="am-events">
            <div className="am-flow" ref={motion.flow}>
              {limited && (
                <div className="sm t2">
                  Showing eight recent or active agents. Select any agent for its activity.
                </div>
              )}
              {failed && (
                <div className="sm warn-t">Some activity couldn’t load. Open the transcript to check.</div>
              )}
              {!events.length && !requests.length && <div className="sm t2">Waiting for activity…</div>}
              {extra}
              {requests.map((req) => {
                const session = agents.find((s) => s.id === req.sessionId);
                return (
                  session && (
                    <Entry
                      key={req.id}
                      session={session}
                      request={req}
                      name={name(session)}
                      lead={session.id === lead}
                      tone="waiting"
                      open={open}
                    />
                  )
                );
              })}
              {groups.map(({ session, item, calls }) => (
                <Entry
                  key={JSON.stringify([session.id, item.id])}
                  session={session}
                  item={item}
                  calls={calls}
                  name={name(session)}
                  visual={visual(session.id)}
                  lead={session.id === lead}
                  tone={tones.get(session.id) ?? ''}
                  open={open}
                />
              ))}
            </div>
          </div>
        </div>
        {!following && (
          <button className="btn sm ag-latest" type="button" onClick={pin}>
            <Icon name="cu" size="s" />
            Latest
          </button>
        )}
      </div>
    </aside>
  );
}

export function MapNotices({
  pending,
  failed,
  review,
  chat,
}: {
  pending: PendingSend[];
  failed: boolean;
  review: boolean;
  chat: () => void;
}) {
  return (
    <>
      {pending.map((p) => (
        <div className="am-pending" key={p.id}>
          {p.text} · Sending…
        </div>
      ))}
      {(failed || review) && (
        <button type="button" className="btn am-review" onClick={chat}>
          {failed ? 'Message not sent · Review in Chat' : 'Review requests in Chat'}
        </button>
      )}
    </>
  );
}

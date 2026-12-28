import type { ChatItem, PermissionRequest, SessionSummary } from '@aieditor/shared';
import { memo, type ReactNode, useLayoutEffect, useRef } from 'react';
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
import { type ActivityRow, toolExcerpt, words } from './mapActivity.ts';
import { useStickToBottom } from './useStickToBottom.ts';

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
        <PermissionButtons req={req} state={state} layout="stack" short />
      ) : (
        <button type="button" className="btn" onClick={() => open(req.sessionId)}>
          Review in Chat <Icon name="cr" />
        </button>
      )}
    </div>
  );
}

function Content({ item, status }: { item: ChatItem; status?: string }) {
  if (item.kind === 'tool') {
    const t = item.toolCall;
    return (
      <details className="am-tool">
        <summary>
          <Icon name={t.changes?.length ? 'file' : 'term'} size="s" />
          <span className="ell">{t.title}</span>
          {status && (
            <span className="am-tool-state" data-state={status}>
              {status}
            </span>
          )}
          {t.changes?.length === 1 && t.changes[0] && (
            <span>
              +{t.changes[0].additions} −{t.changes[0].deletions}
            </span>
          )}
          <Icon name="cr" size="s" />
        </summary>
        <pre>{toolExcerpt(t)}</pre>
      </details>
    );
  }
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
  status,
  request,
  lead,
  tone,
  open,
}: {
  session: SessionSummary;
  item?: ChatItem;
  status?: string;
  request?: PermissionRequest;
  lead: boolean;
  tone: string;
  open: OpenTranscript;
}) {
  const time = timeLabel(item?.at ?? request?.createdAt ?? session.updatedAt);
  const name = lead ? 'Lead agent' : session.title;
  const user = item?.kind === 'user';
  return (
    <div
      className={`am-entry ${tone}`}
      data-at={item?.at}
      data-owner={session.id}
      data-item={item?.id}
      data-ask={request?.id}
      data-send={lead && item?.kind === 'user' ? item.clientSendId : undefined}
    >
      <span className="am-avatar">
        <Icon name={user ? 'user' : lead ? 'agent' : request ? 'lock' : 'layers'} size="s" />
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
      {item && <Content item={item} status={status} />}
      {request && <Decision req={request} open={open} />}
    </div>
  );
});

export function MapFeed({
  active,
  agents,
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
  const pinned = useStickToBottom(filter, [events, requests.length, extra]);
  const lead = agents[0]?.id;
  const current = agents.find((a) => a.id === filter);
  const motion = useFeedMotion(pinned, active);
  const last = useRef<FeedTarget | undefined>(undefined);
  useLayoutEffect(() => {
    if (!attention || attention === last.current) return;
    const target = pinned.content.current?.querySelector(
      `[data-${attention.kind}="${CSS.escape(attention.id)}"]`,
    );
    if (!target) return;
    motion.cancel();
    last.current = attention;
    if (attention.kind === 'send') pinned.pin();
    else pinned.reveal(target);
    if (attention.kind === 'send' && !reducedMotion())
      target.animate?.(
        [
          { opacity: 0.15, transform: 'translateY(30px) scale(.96)' },
          { opacity: 1, transform: 'none' },
        ],
        { duration: 340, easing: settle },
      );
  }, [attention, pinned, motion]);
  const count = Array.from(unseen.values()).reduce((a, b) => a + b, 0);
  return (
    <aside className="am-feed" aria-label="Agent activity">
      <div className="am-feed-head">
        <b>Activity</b>
        <select aria-label="Follow agent" value={filter} onChange={(e) => choose(e.target.value)}>
          <option value="">All agents{count ? ` · ${count} new` : ''}</option>
          {agents.map((s) => (
            <option key={s.id} value={s.id}>
              {s.id === lead ? 'Lead agent' : s.title}
              {unseen.get(s.id) ? ` · ${unseen.get(s.id)} new` : ''}
            </option>
          ))}
        </select>
      </div>
      {current && (
        <button type="button" className="bare am-open" onClick={() => open(current.id)}>
          <span className="ell">Open {filter === lead ? 'lead' : current.title} transcript</span>
          <Icon name="ext" size="s" />
        </button>
      )}
      <div className="fill rel">
        <div className="ag-scroll" ref={pinned.scroller} onScroll={motion.onScroll}>
          <div className="am-events" ref={pinned.content}>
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
              {events.map(({ session, item, status }) => (
                <Entry
                  key={JSON.stringify([session.id, item.id])}
                  session={session}
                  item={item}
                  status={status}
                  lead={session.id === lead}
                  tone={tones.get(session.id) ?? ''}
                  open={open}
                />
              ))}
              {requests.map((req) => {
                const session = agents.find((s) => s.id === req.sessionId);
                return (
                  session && (
                    <Entry
                      key={req.id}
                      session={session}
                      request={req}
                      lead={session.id === lead}
                      tone="waiting"
                      open={open}
                    />
                  )
                );
              })}
              {extra}
            </div>
          </div>
        </div>
        {!pinned.following && (
          <button className="btn sm ag-latest" type="button" onClick={pinned.pin}>
            <Icon name="cd" size="s" />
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

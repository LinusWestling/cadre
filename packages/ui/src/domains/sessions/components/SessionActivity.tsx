import { type ChatItem, formatTool, type SessionSummary, sessionChangedFiles } from '@aieditor/shared';
import { type ReactNode, useState } from 'react';
import { Icon } from '../../../design/Icon.tsx';
import {
  type ActivityGroup,
  type ActivityRow,
  activityLabel,
  activityRows,
  category,
  peerOf,
} from '../activity.ts';
import { useTranscript } from '../data.ts';
import { toolMeta } from '../logic.ts';
import { type ActivityItem, isTaskNote, type ToolItem, timeLabel } from '../timeline.ts';
import './sessionActivity.css';

interface Context {
  viewer: string | undefined;
  sessions: readonly SessionSummary[];
  render: (item: ChatItem) => ReactNode;
  openChat: ((id: string) => void) | undefined;
}
const sections: ActivityGroup[] = ['Needs review', 'In progress', 'Completed', 'Conversations'];
const icons = ['warn', 'clock', 'check', 'mail'];
const count = (n: number, label: string) => n + ' ' + label + (n === 1 ? '' : 's');

export function SessionActivity({ items, ...ctx }: Context & { items: ActivityItem[] }) {
  const [view, setView] = useState<'groups' | 'errors' | 'history' | null>(null);
  const notes = items.filter(isTaskNote);
  const rows = activityRows(
    items.filter((it) => !isTaskNote(it)),
    ctx.viewer,
  );
  const failures = rows.flatMap((r) => r.calls.filter((i) => i.toolCall.status === 'failed'));
  const stopped = rows.reduce((n, r) => n + r.stopped, 0);
  const live = rows.reduce((n, r) => n + r.live, 0);
  const grouped = view === 'groups' || view === 'history';
  const people = new Map<string, SessionSummary>();
  if (view) for (const s of ctx.sessions) people.set(s.id, s);
  const latest = new Map<string, ChatItem>();
  for (const it of items)
    if (it.kind === 'hub' && it.direction === 'report') latest.set(it.fromSessionId, it);
  const entries = rows.map((row) => {
    const peer = row.peer ? people.get(row.peer) : undefined;
    const child = peer && peer.parentId === ctx.viewer ? peer : undefined;
    return { row, peer, child, group: category(row, child) };
  });
  return (
    <div className="sa" data-testid="fold">
      <div className="sa-head">
        <button
          type="button"
          className="bare sa-toggle"
          aria-expanded={grouped}
          onClick={() => setView(grouped ? null : 'groups')}
        >
          <Icon name={grouped ? 'cd' : 'cr'} size="s" />
          <Icon name={rows.some((r) => r.peer) ? 'hub' : 'layers'} size="s" />
          <span className="ell">{activityLabel(rows, notes)}</span>
          {live > 0 && <span className="sa-live">{live} running</span>}
          {stopped > 0 && <span className="warn-t">{stopped} stopped</span>}
        </button>
        {failures.length > 0 && (
          <button
            type="button"
            className="bare sa-issues"
            aria-expanded={view === 'errors'}
            onClick={() => setView(view === 'errors' ? null : 'errors')}
          >
            <Icon name="warn" size="s" />
            {failures.length} failed
          </button>
        )}
        {grouped && (
          <button
            type="button"
            className="bare sa-mode"
            onClick={() => setView(view === 'history' ? 'groups' : 'history')}
          >
            <Icon name={view === 'history' ? 'layers' : 'history'} size="s" />
            {view === 'history' ? 'Grouped' : 'Timeline'}
          </button>
        )}
      </div>
      {view && (
        <div className="sa-board">
          {view === 'errors'
            ? failures.map((it) => <Call key={it.id} item={it} render={ctx.render} />)
            : view === 'history'
              ? items.map((it) => (
                  <div key={it.id} className="sa-event">
                    <time>{timeLabel(it.at).short}</time>
                    <div className="min0">
                      {it.kind === 'tool' ? (
                        <Call item={it} render={ctx.render} />
                      ) : (
                        <Event
                          item={it}
                          actions={it.kind === 'hub' && latest.get(it.fromSessionId) === it}
                          ctx={ctx}
                          title={people.get(peerOf(it, ctx.viewer) ?? '')?.title}
                        />
                      )}
                    </div>
                  </div>
                ))
              : [
                  notes.length > 0 && (
                    <div key="tasks" data-section="Background tasks">
                      <div className="sa-group">
                        <Icon name="clock" size="s" />
                        Background tasks <span>{notes.length}</span>
                      </div>
                      {notes.map((n) => (
                        <div key={n.id} className="sa-event">
                          <time>{timeLabel(n.at).short}</time>
                          <div className="min0">{ctx.render(n)}</div>
                        </div>
                      ))}
                    </div>
                  ),
                  ...sections.map((section, i) => {
                    const matches = entries.filter((e) => e.group === section);
                    return (
                      matches.length > 0 && (
                        <div key={section} data-section={section}>
                          <div className="sa-group">
                            <Icon name={icons[i] ?? 'layers'} size="s" />
                            {section} <span>{matches.length}</span>
                          </div>
                          {matches.map(({ row, peer, child }) => (
                            <SessionRow key={row.peer ?? ''} row={row} ctx={ctx} peer={peer} child={child} />
                          ))}
                        </div>
                      )
                    );
                  }),
                ]}
        </div>
      )}
    </div>
  );
}

function SessionRow({
  row,
  ctx,
  peer,
  child,
}: {
  row: ActivityRow;
  ctx: Context;
  peer: SessionSummary | undefined;
  child: SessionSummary | undefined;
}) {
  const [open, setOpen] = useState(false);
  const title = row.peer ? peer?.title || 'Session ' + row.peer.slice(0, 8) : 'This session';
  const messages = row.items.filter((it) => it.kind === 'hub').length;
  const status = row.failed
    ? row.failed + ' failed'
    : row.stopped
      ? row.stopped + ' stopped'
      : row.live
        ? 'Running'
        : child?.state;
  return (
    <div className="sa-session">
      <button type="button" className="bare sa-row" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Icon name={open ? 'cd' : 'cr'} size="s" />
        <Icon name={child ? 'agent' : row.peer ? 'mail' : 'term'} size="s" />
        <span className="ell sa-title" title={title}>
          {title}
        </span>
        {status && status !== 'idle' && status !== 'done' && (
          <span className={category(row, child) === 'Needs review' ? 'bad-t' : 'sa-live'}>{status}</span>
        )}
        <span>
          {row.calls.length
            ? count(row.calls.length, 'call')
            : messages
              ? count(messages, 'message')
              : count(row.items.length, 'thought')}
        </span>
        {row.duration && !row.live && <span className="sa-time">{row.duration}</span>}
      </button>
      {open && <ActivityDetail row={row} ctx={ctx} peer={peer} childId={child?.id} />}
    </div>
  );
}

function ActivityDetail({
  row,
  ctx,
  peer,
  childId,
}: {
  row: ActivityRow;
  ctx: Context;
  peer: SessionSummary | undefined;
  childId: string | undefined;
}) {
  // Only read a child's own tools when the user expands it. Never bind its edits to the parent's revert controls.
  const child = useTranscript(childId ?? null);
  const [selected, select] = useState('');
  const extra = child.items.filter((it): it is ToolItem => it.kind === 'tool');
  const calls = [...row.calls, ...extra];
  const files = sessionChangedFiles(calls.map((c) => c.toolCall));
  const groups = [
    ['Report', row.items.filter((e) => e.kind === 'hub' && e.direction === 'report')],
    ['Messages', row.items.filter((e) => e.kind === 'hub' && e.direction === 'message')],
    ['Files', files],
    ['Tool calls', calls],
    ['Assignment', row.items.filter((e) => e.kind === 'hub' && e.direction === 'task')],
    ['Thinking', row.items.filter((e) => e.kind === 'thought')],
  ] as const;
  const tabs = groups.filter(([, a]) => a.length);
  const active = tabs.find(([name]) => name === selected) ?? tabs[0];
  return (
    <div className="sa-sheet">
      <div className="sa-nav">
        {tabs.map(([name, entries]) => (
          <button
            type="button"
            className="bare"
            key={name}
            aria-pressed={name === active?.[0]}
            onClick={() => select(name)}
          >
            {name}
            {(entries.length > 1 || name === 'Files' || name === 'Tool calls') && (
              <span>{entries.length}</span>
            )}
          </button>
        ))}
        {peer && ctx.openChat && (
          <button
            type="button"
            className="bare sa-open"
            aria-label="Open chat"
            onClick={() => ctx.openChat?.(peer.id)}
          >
            <span>Open chat</span>
            <Icon name="ext" size="s" />
          </button>
        )}
      </div>
      {childId && child.error && <div className="xs t3">Child history unavailable</div>}
      {active && (
        <div className="sa-pane">
          {active[0] === 'Files' ? (
            files.map((f) => (
              <div key={f.path} className="sa-file">
                <Icon name="file" size="s" />
                <code>{f.path}</code>
                {f.reverted ? (
                  'Reverted'
                ) : (
                  <>
                    <span className="ok-t">+{f.additions}</span>
                    <span className="bad-t">−{f.deletions}</span>
                  </>
                )}
              </div>
            ))
          ) : active[0] === 'Tool calls' ? (
            <>
              {row.calls.map((it) => (
                <Call key={it.id} item={it} render={ctx.render} />
              ))}
              {extra.length > 0 && (
                <>
                  <div className="sa-group">Child history</div>
                  {extra.map((it) => (
                    <Call key={it.id} item={it} />
                  ))}
                </>
              )}
            </>
          ) : active[0] === 'Report' && active[1].length > 1 ? (
            <>
              {active[1].slice(-1).map((it) => (
                <Event key={it.id} item={it} ctx={ctx} title={peer?.title} />
              ))}
              <details className="sa-call">
                <summary>Earlier reports ({active[1].length - 1})</summary>
                {active[1].slice(0, -1).map((it) => (
                  <Event key={it.id} item={it} actions={false} ctx={ctx} title={peer?.title} />
                ))}
              </details>
            </>
          ) : (
            active[1].map((it) => <Event key={it.id} item={it} ctx={ctx} title={peer?.title} />)
          )}
        </div>
      )}
    </div>
  );
}

function Event({
  item,
  ctx,
  title,
  actions = true,
}: {
  actions?: boolean;
  item: ChatItem;
  ctx: Context;
  title: string | undefined;
}) {
  if (item.kind !== 'hub')
    return item.kind === 'thought' ? <div className="sa-quote">{item.text}</div> : ctx.render(item);
  const incoming = item.toSessionId === ctx.viewer;
  return (
    <div className="sa-message" data-testid="hub-item" data-direction={item.direction}>
      <div className="sa-by">
        <Icon name={incoming ? 'down' : 'up'} size="s" />
        {item.direction === 'task' ? 'Assignment' : item.direction === 'report' ? 'Report' : 'Message'}{' '}
        {incoming ? 'from' : 'to'} {title || 'another session'} · {timeLabel(item.at).short}
      </div>
      <blockquote className="sa-quote" data-untrusted="true">
        {item.text}
      </blockquote>
      {actions && incoming && item.direction === 'report' && ctx.render(item)}
    </div>
  );
}

function Call({ item, render }: { item: ToolItem; render?: Context['render'] }) {
  const [open, setOpen] = useState(false);
  const t = item.toolCall;
  const meta = toolMeta(t);
  return (
    <details className="sa-call" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>
        <Icon name={meta.icon} size="s" />
        <span className="ell">{formatTool(t.kind, t.title).text || t.title || meta.label}</span>
        <span className={t.status === 'failed' ? 'bad-t' : 't3'}>{meta.statusText || t.status}</span>
      </summary>
      {open && (
        <>
          {' '}
          <div className="sa-quote mono">{t.title}</div>
          {render ? (
            render(item)
          ) : (
            <div className="sa-quote mono">
              {t.output}
              {t.changes?.map((c) => (
                <div key={c.path}>{c.patch ?? c.path}</div>
              ))}
            </div>
          )}
          {render && t.output && t.kind !== 'execute' && t.status !== 'running' && (
            <div className="sa-quote mono">{t.output}</div>
          )}
        </>
      )}
    </details>
  );
}

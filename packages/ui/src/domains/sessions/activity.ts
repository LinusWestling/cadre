import type { ChatItem, SessionSummary } from '@aieditor/shared';
import { type ActivityItem, elapsed, isFinished, type TaskNote, type ToolItem } from './timeline.ts';

export type ActivityGroup = 'Needs review' | 'In progress' | 'Completed' | 'Conversations';
export interface ActivityRow {
  peer: string | undefined;
  items: ActivityItem[];
  calls: ToolItem[];
  failed: number;
  stopped: number;
  live: number;
  duration: string;
}

export function peerOf(item: ChatItem, viewer: string | undefined) {
  if (item.kind === 'hub') return item.fromSessionId === viewer ? item.toSessionId : item.fromSessionId;
  if (item.kind === 'tool') return item.toolCall.childSessionId;
  return undefined;
}

/** Never assign a command to a child based on timing or a matching title. */
export function activityRows(items: ActivityItem[], viewer: string | undefined): ActivityRow[] {
  const rows = new Map<string | undefined, ActivityItem[]>();
  for (const item of items) {
    const peer = peerOf(item, viewer);
    const bucket = rows.get(peer);
    if (bucket) bucket.push(item);
    else rows.set(peer, [item]);
  }
  return [...rows].map(([peer, events]) => {
    const calls = events.filter((it): it is ToolItem => it.kind === 'tool');
    const start = Date.parse(events[0]?.at ?? '');
    let end = start;
    let failed = 0,
      stopped = 0,
      live = 0;
    for (const event of events) {
      end = Math.max(end, Date.parse(event.at));
      if (event.kind !== 'tool') continue;
      const c = event.toolCall;
      if (c.endedAt) end = Math.max(end, Date.parse(c.endedAt));
      if (c.status === 'failed') failed++;
      if (c.status === 'cancelled') stopped++;
      if (!isFinished(c)) live++;
    }
    return {
      peer,
      items: events,
      calls,
      failed,
      stopped,
      live,
      duration: end - start >= 1000 ? elapsed(end - start) : '',
    };
  });
}

export function category(row: ActivityRow, child?: SessionSummary): ActivityGroup {
  if (
    row.failed ||
    row.stopped ||
    child?.state === 'error' ||
    child?.state === 'stopped' ||
    child?.state === 'login-needed' ||
    child?.state === 'paused'
  )
    return 'Needs review';
  if (row.live || child?.state === 'running' || child?.state === 'waiting' || child?.state === 'starting')
    return 'In progress';
  if (row.calls.length || row.items.some((it) => it.kind === 'hub' && it.direction === 'report'))
    return 'Completed';
  return 'Conversations';
}

/** One background task has its name in the label; several are counted. The updates of one monitor are one task. */
export function activityLabel(rows: ActivityRow[], notes: readonly TaskNote[] = []) {
  const peers = rows.filter((r) => r.peer).length;
  const calls = rows.reduce((n, r) => n + r.calls.length, 0);
  const messages = rows.reduce((n, r) => n + r.items.filter((it) => it.kind === 'hub').length, 0);
  const count = (n: number, s: string) => (n ? n + ' ' + s + (n === 1 ? '' : 's') : '');
  const tasks = new Set(notes.map((n) => n.text)).size;
  if (tasks === 1 && !rows.length) return notes[0]?.text ?? '';
  return (
    [
      count(peers, 'agent'),
      count(calls, 'tool call') || count(messages, 'message'),
      count(tasks, 'background task'),
    ]
      .filter(Boolean)
      .join(' · ') || 'Thinking'
  );
}

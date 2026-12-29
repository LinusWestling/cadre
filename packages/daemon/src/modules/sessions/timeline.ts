import { randomUUID } from 'node:crypto';
import {
  type ChatItem,
  changedFilesTotals,
  planProgress,
  type SessionSummary,
  sessionChangedFiles,
  summarizeTools,
} from '@aieditor/shared';

/** A transcript keeps its newest items only. */
export const MAX_ITEMS = 5000;

/** A session's transcript: items in order and where each id sits (for in-place replacement). */
export interface Timeline {
  items: ChatItem[];
  index: Map<string, number>;
  revisions: Revisions;
  /** Keep only the id once the message has aged out, so a phone retry cannot run it again. */
  prunedSendIds?: string[];
}

/** Which items changed when, so a client can ask for only what is new to it. In memory only, never saved. */
export interface Revisions {
  /** Identifies this in-memory transcript: a cursor from before a restart does not match. */
  epoch: string;
  /** Goes up by one with every added or changed item. */
  last: number;
  /** The revision each item got its current content at; absent: it was there when the transcript was loaded. */
  byId: Map<string, number>;
  /** The revision at which items were last dropped; a list of changes cannot say that. */
  droppedAt: number;
}

/** A transcript, or what changed in it (session.get). */
export interface Transcript {
  items: ChatItem[];
  cursor: string;
  partial: boolean;
}

export function newTimeline(items: ChatItem[] = []): Timeline {
  return {
    items,
    index: indexItems(items),
    revisions: { epoch: randomUUID(), last: 0, byId: new Map(), droppedAt: 0 },
  };
}

/** What was added or changed after the cursor `since`, or everything when that cannot be told. */
export function transcriptSince(t: Timeline, since?: string): Transcript {
  const { epoch, last, byId, droppedAt } = t.revisions;
  const cursor = `${epoch}.${last}`;
  const known = since?.startsWith(`${epoch}.`) ? since.slice(epoch.length + 1) : '';
  const from = /^\d{1,15}$/.test(known) ? Number(known) : -1;
  if (from < droppedAt || from > last) return { items: t.items, cursor, partial: false };
  return { items: t.items.filter((it) => (byId.get(it.id) ?? 0) > from), cursor, partial: true };
}

function touch(t: Timeline, id: string): void {
  t.revisions.last += 1;
  t.revisions.byId.set(id, t.revisions.last);
}

export const now = () => new Date().toISOString();

export function indexItems(items: ChatItem[]): Map<string, number> {
  return new Map(items.map((it, i) => [it.id, i]));
}

export function findItem(t: Timeline, id: string): ChatItem | undefined {
  const at = t.index.get(id);
  return at === undefined ? undefined : t.items[at];
}

/** Replace the item with this id, else append it (dropping the oldest past MAX_ITEMS). Returns what happened. */
export function putItem(t: Timeline, item: ChatItem): 'append' | 'replace' {
  const at = t.index.get(item.id);
  touch(t, item.id);
  if (at !== undefined) {
    t.items[at] = item;
    return 'replace';
  }
  t.items.push(item);
  t.index.set(item.id, t.items.length - 1);
  if (t.items.length > MAX_ITEMS) {
    for (const old of t.items.splice(0, t.items.length - MAX_ITEMS)) {
      t.revisions.byId.delete(old.id);
      if (old.kind === 'user' && old.clientSendId) {
        t.prunedSendIds ??= [];
        t.prunedSendIds.push(old.clientSendId);
      }
    }
    t.revisions.droppedAt = t.revisions.last;
    t.index = indexItems(t.items);
  }
  return 'append';
}

/** Mark running tool calls (and streaming replies) of a stopped session as finished; `replaced` sees each change. */
export function settleItems(t: Timeline, replaced?: (item: ChatItem) => void): void {
  t.items.forEach((it, i) => {
    let item: ChatItem;
    if (it.kind === 'tool' && ['pending', 'running', 'awaiting-permission'].includes(it.toolCall.status)) {
      item = {
        ...it,
        toolCall: { ...it.toolCall, status: 'cancelled', endedAt: it.toolCall.endedAt ?? now() },
      };
    } else if (it.kind === 'agent' && it.streaming) {
      item = { ...it, streaming: false };
    } else return;
    t.items[i] = item;
    touch(t, item.id);
    replaced?.(item);
  });
}

/**
 * What the sidebar and the Live Activity say about this transcript (`recent`, `toolCount`, `changes`, `plan`), or
 * null when unchanged. A plan that has scrolled out of the kept items keeps its last known progress.
 */
export function recentPatch(
  items: ChatItem[],
  summary: SessionSummary,
): Pick<SessionSummary, 'recent' | 'toolCount' | 'changes' | 'plan'> | null {
  const { recent, total } = summarizeTools(items);
  const last = items.findLast((it) => it.kind === 'plan');
  const plan = last?.kind === 'plan' ? planProgress(last.entries) : summary.plan;
  const { n, a, d } = changedFilesTotals(
    sessionChangedFiles(items.flatMap((it) => (it.kind === 'tool' ? [it.toolCall] : []))),
  );
  const changes = n ? { files: n, additions: a, deletions: d } : undefined;
  const same = (x: unknown, y: unknown) => JSON.stringify(x) === JSON.stringify(y);
  if (
    summary.toolCount === total &&
    same(summary.recent ?? [], recent) &&
    same(summary.changes ?? null, changes ?? null) &&
    same(summary.plan ?? null, plan ?? null)
  )
    return null;
  return { recent, toolCount: total, changes, plan };
}

export function systemItem(level: 'info' | 'warn' | 'error', text: string, code?: string): ChatItem {
  return { kind: 'system', id: randomUUID(), at: now(), level, text, ...(code ? { code } : {}) };
}

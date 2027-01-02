import {
  type ChatItem,
  type PermissionRequest,
  planProgress,
  type SessionSummary,
  type ToolCall,
} from '@aieditor/shared';
import { isLive } from '../../domains/sessions/archive.ts';
import { toneOf } from '../../domains/sessions/list.ts';
import { orderItems } from '../../domains/sessions/timeline.ts';

// An archived agent leaves the map at once. Its step in the chat still opens it.
export function directBranches(sessions: SessionSummary[], lead: string | ReadonlySet<string>) {
  const parents = typeof lead === 'string' ? new Set([lead]) : lead;
  return sessions.filter((s) => s.parentId && parents.has(s.parentId) && !s.archived);
}

export function mapFamily(sessions: SessionSummary[], lead: string) {
  const oldest = (a: SessionSummary, b: SessionSummary) => a.createdAt.localeCompare(b.createdAt);
  const parents = directBranches(sessions, lead).sort(oldest);
  // Only direct children can host a fork. Keep the same order for cards, wires and the feed.
  const workers = new Map(parents.map((s) => [s.id, [] as SessionSummary[]]));
  if (parents.length) {
    for (const s of directBranches(sessions, new Set(workers.keys()))) {
      if (s.id !== lead && s.parentId) workers.get(s.parentId)?.push(s);
    }
  }
  const groups = parents.map((parent) => ({ parent, workers: workers.get(parent.id)?.sort(oldest) ?? [] }));
  return { groups, branches: groups.flatMap(({ parent, workers }) => [parent, ...workers]) };
}

// A shared "Accounts: …" belongs in the heading. Never shorten an unrelated title or mutate the session.
export function mapTitles(lead: SessionSummary, parents: SessionSummary[]) {
  const match = /^([^:]+):\s+/.exec(parents[0]?.title ?? '');
  const prefix = match?.[0];
  const shared =
    prefix &&
    parents.length > 1 &&
    parents.every((s) => s.title.startsWith(prefix) && s.title.slice(prefix.length).trim());
  const heading = shared ? match[1]!.trim() : lead.title;
  const name = (s: SessionSummary) => {
    if (s.id === lead.id) return 'Lead agent';
    if (!shared || !s.title.startsWith(prefix)) return s.title;
    const task = s.title.slice(prefix.length).trim();
    return task ? task.charAt(0).toUpperCase() + task.slice(1) : s.title;
  };
  return { heading, name };
}

export function phase(s: SessionSummary, waiting: boolean) {
  const tone = toneOf(s, waiting);
  if (waiting) return 'Needs you';
  if (s.statusLine === 'stopping') return 'Stopping';
  if (s.state === 'login-needed') return 'Sign in';
  if (tone === 'bad') return 'Failed';
  if (tone === 'need') return 'Needs you';
  if (tone === 'run') return 'Working';
  return s.state === 'done'
    ? 'Done'
    : s.state === 'idle'
      ? 'Idle'
      : s.state === 'paused'
        ? 'Paused'
        : 'Stopped';
}

export function tint(status: string) {
  if (status === 'Failed') return 'failed';
  if (['Needs you', 'Sign in', 'Paused'].includes(status)) return 'waiting';
  return status === 'Working' ? 'working' : 'quiet';
}

// Keep the transcript fan-out small. A focused
// branch always gets a slot, even in a long-lived session with many past turns.
export function readers(branches: SessionSummary[], selected: string, waiting: Set<string>) {
  const rank = (s: SessionSummary) =>
    s.id === selected ? 3 : waiting.has(s.id) ? 2 : toneOf(s, false) ? 1 : 0;
  return [...branches]
    .sort((a, b) => rank(b) - rank(a) || b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, 8);
}

export function visibleRequests(agents: SessionSummary[], perms: PermissionRequest[]) {
  const ids = new Set(agents.map((s) => s.id));
  return perms.filter((p) => ids.has(p.sessionId)).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

// Repair echoes and split browser status rows before applying the cap. Every
// feed link must use the same item ID as its destination in Timeline.
export function excerpt(items: ChatItem[]) {
  return orderedExcerpt(orderItems(items));
}

export function orderedExcerpt({ main, pending }: ReturnType<typeof orderItems>) {
  const recent: ChatItem[] = pending.slice(-60).reverse();
  for (let i = main.length - 1; i >= 0 && recent.length < 60; i--) {
    const it = main[i];
    if (
      !it ||
      it.kind === 'thought' ||
      (it.kind === 'system' && (it.code === 'yolo-on' || it.code === 'yolo-off'))
    )
      continue;
    // Keep the delivery order that orderItems established when sorting feed events.
    recent.push(it.kind === 'user' && it.delivery === 'sent' && it.sentAt ? { ...it, at: it.sentAt } : it);
  }
  // Chat pins queued messages below the turn. The feed's read marker follows time.
  return recent.reverse().sort((a, b) => a.at.localeCompare(b.at));
}

export function words(it: ChatItem) {
  switch (it.kind) {
    case 'tool':
      return it.toolCall.title;
    case 'plan': {
      const p = planProgress(it.entries);
      return p ? `Plan · ${p.done}/${p.total} ${p.step ?? ''}` : 'Plan updated';
    }
    case 'user':
      return [
        it.text,
        ...(it.images ?? []).map((i) => i.name),
        it.delivery && it.delivery !== 'sent' ? it.delivery : '',
      ]
        .filter(Boolean)
        .join(' · ');
    default:
      return it.text;
  }
}

export type Snapshot = { items: ChatItem[]; failed: boolean };

export function branchMessage(
  session: SessionSummary,
  snapshot: Snapshot | undefined,
  working: number,
  request: PermissionRequest | undefined,
) {
  if (request)
    return request.kind === 'question' ? 'Question awaiting your answer' : 'Waiting for your approval';
  if (working) return `${working} ${working === 1 ? 'worker' : 'workers'} active`;
  if (session.plan?.step) return session.plan.step;
  const last = snapshot?.items.findLast(
    (i) =>
      (i.kind === 'hub' && i.direction === 'report' && i.fromSessionId === session.id) ||
      (i.kind === 'agent' && i.text.trim()),
  );
  if (last) return last.kind === 'hub' ? `Report · “${last.text}”` : words(last);
  const files = session.changes?.files;
  if (files) return `${files} ${files === 1 ? 'file' : 'files'} changed`;
  return `${session.toolCount ?? 0} ${session.toolCount === 1 ? 'tool call' : 'tool calls'}`;
}

export type ActivityRow = { session: SessionSummary; item: ChatItem; status?: string };

const toolLabels = {
  pending: 'Queued',
  'awaiting-permission': 'Waiting',
  running: 'Running',
  completed: 'Done',
  failed: 'Failed',
  cancelled: 'Cancelled',
};

// Tool and session events can arrive in either order. Never revive work from
// an earlier turn while the session's summary catches up.
function toolLabel(session: SessionSummary, item: Extract<ChatItem, { kind: 'tool' }>, current: boolean) {
  const tool = item.toolCall;
  if (tool.status === 'failed' || tool.status === 'completed' || tool.status === 'cancelled')
    return toolLabels[tool.status];
  const recent = session.recent?.find((c) => c.id === item.id)?.status;
  if (recent === 'completed' || recent === 'cancelled' || recent === 'failed') return toolLabels[recent];
  if (!current || tool.endedAt || session.archived || session.statusLine === 'stopping') return undefined;
  if (!isLive(session)) return undefined;
  return toolLabels[tool.status];
}

export function merged(
  agents: SessionSummary[],
  snapshots: Map<string, Snapshot>,
  filter: string,
  requests: PermissionRequest[],
) {
  const events: ActivityRow[] = [];
  for (const session of agents) {
    if (filter && filter !== session.id) continue;
    const snapshot = snapshots.get(session.id);
    if (!snapshot) continue;
    const turn = snapshot.items.findLastIndex(
      (i) => i.kind === 'user' && (!i.delivery || i.delivery === 'sent'),
    );
    for (const [index, item] of snapshot.items.entries()) {
      if (
        item.kind === 'tool' &&
        requests.some((p) => p.sessionId === session.id && p.toolCallId === item.toolCall.id)
      )
        continue;
      // Hub exchanges appear on both sides. Prefer the sender's copy in
      // the combined feed. deliverHubMessage assigns a different id to
      // each copy and preserves the message timestamp and endpoints.
      if (
        item.kind === 'hub' &&
        !filter &&
        item.fromSessionId !== session.id &&
        snapshots
          .get(item.fromSessionId)
          ?.items.some(
            (i) =>
              i.kind === 'hub' &&
              i.at === item.at &&
              i.direction === item.direction &&
              i.fromSessionId === item.fromSessionId &&
              i.toSessionId === item.toSessionId &&
              i.text === item.text,
          )
      )
        continue;
      const status =
        item.kind === 'tool' ? toolLabel(session, item, !snapshot.failed && index > turn) : undefined;
      events.push({ session, item, status });
    }
  }
  return events.sort((a, b) => a.item.at.localeCompare(b.item.at)).slice(-120);
}

export type FeedCall = { id: string; tool: ToolCall; status?: string };
type FeedGroup = { session: SessionSummary; item: ChatItem; calls: FeedCall[] };

// Group only neighbours in the merged timeline. A different speaker or a new turn starts a new entry.
export function feedGroups(events: ActivityRow[]) {
  const groups: FeedGroup[] = [];
  for (const { session, item, status } of events) {
    const last = groups.at(-1);
    const attach =
      item.kind === 'tool' &&
      last?.session.id === session.id &&
      ['agent', 'plan', 'hub', 'tool'].includes(last.item.kind);
    const group: FeedGroup = attach ? last : { session, item, calls: [] };
    if (!attach) groups.push(group);
    if (item.kind === 'tool') group.calls.push({ id: item.id, tool: item.toolCall, status });
  }
  return groups.reverse();
}

// A streaming update replaces an item. Only a new id newer than the last read
// event contributes to the badge, never a token, a replay or an older backfill.
export function unread(items: ChatItem[], last: ChatItem | undefined) {
  if (!last) return 0;
  const index = items.findIndex((i) => i.id === last.id);
  if (index < 0) return items.filter((i) => i.at > last.at).length;
  return items.filter((item, i) => i > index && item.at >= last.at).length;
}

export function summary(agents: SessionSummary[], requests: PermissionRequest[]) {
  const ask = requests[0];
  const owner = agents.find((a) => a.id === ask?.sessionId);
  if (owner && ask)
    return `${owner === agents[0] ? 'Lead agent' : owner.title} ${ask.kind === 'question' ? 'has a question' : ask.kind === 'network' ? 'needs network access' : 'needs your approval'}.`;
  const urgent = agents.find((s) => ['bad', 'need'].includes(toneOf(s, false)));
  if (urgent) return `${urgent.title} · ${phase(urgent, false)}`;
  const lead = agents[0];
  if (lead?.state === 'stopped') return 'Lead agent stopped';
  const running = agents.slice(1).filter((s) => toneOf(s, false) === 'run');
  if (running.length > 1) return `${running.length} agents are working.`;
  if (running[0]) return `${running[0].title} is working.`;
  return lead && toneOf(lead, false) === 'run' ? 'Lead agent is working.' : undefined;
}

// Keep previews inexpensive. The linked transcript owns full diffs and undo.
export function toolExcerpt(t: ToolCall) {
  const files = (t.changes ?? [])
    .slice(0, 12)
    .map((c) =>
      [`${c.path} +${c.additions} −${c.deletions}${c.reverted ? ' · reverted' : ''}`, c.patch?.slice(0, 2400)]
        .filter(Boolean)
        .join('\n'),
    );
  return [t.title, ...files, ...(t.locations ?? []).slice(0, 12).map((l) => l.path), t.output?.slice(-5000)]
    .filter(Boolean)
    .join('\n')
    .slice(0, 8000);
}

export type Phase = ReturnType<typeof phase>;
export type Activity = Phase | 'Reading' | 'Editing' | 'Running';

// Never infer work from command titles. Either source may observe completion first.
export function activity(
  status: Phase,
  items?: ChatItem[],
  recent?: SessionSummary['recent'],
): { visual: Activity; tool?: ToolCall } {
  if (status !== 'Working' || !items) return { visual: status };
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i];
    // The excerpt also includes messages still waiting to reach the agent.
    if (item?.kind === 'user' && (!item.delivery || item.delivery === 'sent')) break;
    if (item?.kind !== 'tool' || item.toolCall.status !== 'running' || item.toolCall.endedAt) continue;
    const summary = recent?.find((c) => c.id === item.id);
    if (
      summary &&
      (summary.status === 'completed' || summary.status === 'cancelled' || summary.status === 'failed')
    )
      continue;
    switch (item.toolCall.kind) {
      case 'read':
      case 'search':
      case 'fetch':
        return { visual: 'Reading', tool: item.toolCall };
      case 'edit':
      case 'move':
      case 'delete':
        return { visual: 'Editing', tool: item.toolCall };
      case 'execute':
        return { visual: 'Running', tool: item.toolCall };
    }
  }
  return { visual: status };
}
export function moving(state: Activity) {
  return state === 'Working' || state === 'Reading' || state === 'Editing' || state === 'Running';
}

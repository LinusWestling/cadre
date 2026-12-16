import {
  type ChatItem,
  formatTool,
  isTodoTool,
  type PermissionRequest,
  type SessionSummary,
  type ToolCall,
  type ToolKind,
} from '@aieditor/shared';
import { finishedChildren, isLive } from './archive.ts';
import type { Tone } from './list.ts';

/**
 * Sub-agents (origin `subagent`) run inside their parent's CLI. They are shown as lanes on a time line in the
 * parent's chat, never as rows in the sidebar; sub-sessions (origin `hub`) stay in the sidebar. This file
 * holds the rules: who is a lane, which turn it belongs to, what a lane draws and where the sidebar points
 * while a sub-agent's transcript is open.
 */
export const isSubagent = (s: Pick<SessionSummary, 'origin'>): boolean => s.origin === 'subagent';

/**
 * `finishedChildren` as rows of the sidebar, from the full list: sub-agents have no row, but one still working keeps its
 * session out of "finished".
 */
export const finishedRows = (every: SessionSummary[], id: string): SessionSummary[] =>
  finishedChildren(every, id).filter((s) => !isSubagent(s));

/** What the sidebar lists: everything except sub-agents (one whose parent is gone stays, or it would be lost). */
export function sidebarSessions(all: SessionSummary[]): SessionSummary[] {
  const ids = new Set(all.map((s) => s.id));
  return all.filter((s) => !isSubagent(s) || !s.parentId || !ids.has(s.parentId));
}

/** The sidebar row that stands for `id`: the session itself, or the one its sub-agent runs in. */
export function sidebarAnchor(id: string, byId: ReadonlyMap<string, SessionSummary>): string {
  let cur = byId.get(id);
  const seen = new Set<string>();
  while (cur && isSubagent(cur) && cur.parentId && byId.has(cur.parentId) && !seen.has(cur.id)) {
    seen.add(cur.id);
    cur = byId.get(cur.parentId);
  }
  return cur?.id ?? id;
}

/** Permission requests as the sidebar shows them: a sub-agent's request is on the row it runs in. */
export function anchorPermissions(
  perms: PermissionRequest[],
  byId: ReadonlyMap<string, SessionSummary>,
): PermissionRequest[] {
  return perms.map((p) => {
    const sessionId = sidebarAnchor(p.sessionId, byId);
    return sessionId === p.sessionId ? p : { ...p, sessionId };
  });
}

/**
 * Claude files a sub-agent's request under the session it runs in. In the sub-agent's own transcript it belongs
 * to the step that waits for it, so that it can be answered there too.
 */
export function claimPermissions(
  perms: PermissionRequest[],
  id: string,
  items: readonly ChatItem[],
): PermissionRequest[] {
  const waiting = new Set(
    items.flatMap((it) =>
      it.kind === 'tool' && it.toolCall.status === 'awaiting-permission' ? [it.toolCall.id] : [],
    ),
  );
  return perms.map((p) =>
    p.sessionId !== id && p.toolCallId && waiting.has(p.toolCallId) ? { ...p, sessionId: id } : p,
  );
}

/** What the sub-agents chip of a chat opens: a working child first, else the newest one. */
export function subsTarget(
  all: readonly SessionSummary[],
  id: string | undefined,
  hasLanes: boolean,
): { id: string; opens: 'lane' | 'transcript' | 'session' } | undefined {
  const kids = all.filter((s) => s.parentId === id && !s.archived);
  const s = kids.find(isLive) ?? kids.at(-1);
  return s && { id: s.id, opens: hasLanes ? 'lane' : isSubagent(s) ? 'transcript' : 'session' };
}

export interface LaneSession {
  s: SessionSummary;
  /** 0: started by the session itself; 1: by one of those, and so on. */
  depth: number;
}

/** Work an agent handed off gets a lane: its own sub-agents and the sessions it started through the hub. */
const hasLane = (s: Pick<SessionSummary, 'origin'>): boolean => isSubagent(s) || s.origin === 'hub';

/** Everything handed off below `id` (archived too: a finished turn keeps its lanes), each under its parent. */
export function laneSessions(all: SessionSummary[], id: string): LaneSession[] {
  const kids = new Map<string, SessionSummary[]>();
  for (const s of all) {
    if (!hasLane(s) || !s.parentId) continue;
    const list = kids.get(s.parentId);
    if (list) list.push(s);
    else kids.set(s.parentId, [s]);
  }
  const out: LaneSession[] = [];
  const seen = new Set<string>([id]);
  const walk = (p: string, depth: number) => {
    for (const s of (kids.get(p) ?? []).sort((a, b) => a.createdAt.localeCompare(b.createdAt))) {
      if (seen.has(s.id)) continue;
      seen.add(s.id);
      out.push({ s, depth });
      walk(s.id, depth + 1);
    }
  };
  walk(id, 0);
  return out;
}

/**
 * The sub-agents that run inside session `id` itself, whose requests are answered in its chat. One started by a
 * hub session among the lanes runs in that session's checkout, so its requests belong to that chat.
 */
export function ownSubagents(lanes: readonly LaneSession[], id: string): SessionSummary[] {
  const inside = new Set([id]);
  // Lanes list a parent before what it started.
  return lanes.flatMap(({ s }) => {
    if (!isSubagent(s) || !s.parentId || !inside.has(s.parentId)) return [];
    inside.add(s.id);
    return [s];
  });
}

/** The sub-agents one turn started, placed in the chat where the first of them began. */
export interface LanesItem {
  kind: 'lanes';
  id: string;
  at: string;
  /** When the turn began: the lead lane starts here. */
  turnAt: string;
  lanes: LaneSession[];
}
export type ChatEntry = ChatItem | LanesItem;

/**
 * The `agent` tool calls that started these sub-agents: each says the same as its lane. Without a child id the
 * titles must match, and one lane answers for one call, so a call whose sub-agent has not begun stays visible.
 */
function startCalls(items: readonly ChatItem[], lanes: readonly LaneSession[]): Set<ToolCall> {
  const calls = items.flatMap((it) =>
    it.kind === 'tool' &&
    it.toolCall.kind === 'agent' &&
    it.toolCall.status !== 'failed' &&
    it.toolCall.status !== 'awaiting-permission'
      ? [it.toolCall]
      : [],
  );
  const free = new Map(lanes.map(({ s }) => [s.id, s]));
  const out = new Set<ToolCall>();
  for (const c of calls) if (c.childSessionId && free.delete(c.childSessionId)) out.add(c);
  for (const c of calls) {
    if (c.childSessionId) continue;
    const text = formatTool(c.kind, c.title).text.replace(/^Sub-agent: /, '');
    const own = [...free.values()].find((s) => s.title === text);
    if (own && free.delete(own.id)) out.add(c);
  }
  return out;
}

/** When an entry took effect: a queued message counts from its delivery. */
const timeOf = (it: ChatEntry): string => (it.kind === 'user' && it.sentAt ? it.sentAt : it.at);

/**
 * Put the lanes into a chat's (ordered) items: one entry per turn that started sub-agents, at the time the
 * first one started. Tool rows that only say "started this sub-agent" are dropped.
 */
export function withLanes(items: ChatItem[], lanes: LaneSession[]): ChatEntry[] {
  if (lanes.length === 0) return items;
  const started = startCalls(items, lanes);
  const kept = items.filter((it) => !(it.kind === 'tool' && started.has(it.toolCall)));
  // Turns begin at a user message or at a turn Claude Code injects (a background task finished).
  const starts = items
    .filter(
      (it) =>
        (it.kind === 'user' && it.delivery !== 'queued') ||
        (it.kind === 'system' && it.code === 'task-notification'),
    )
    .map(timeOf)
    .sort();
  const turns = new Map<string, LaneSession[]>();
  let key = '';
  for (const lane of lanes) {
    // A nested sub-agent stays with the one that started it.
    if (lane.depth === 0)
      key = starts.findLast((t) => Date.parse(t) <= Date.parse(lane.s.createdAt)) ?? starts[0] ?? '';
    turns.set(key, [...(turns.get(key) ?? []), lane]);
  }
  const out: ChatEntry[] = [...kept];
  for (const [turnAt, group] of turns) {
    const first = group[0] as LaneSession;
    const at = first.s.createdAt;
    const item: LanesItem = {
      kind: 'lanes',
      id: `lanes:${first.s.id}`,
      at,
      turnAt: turnAt || at,
      lanes: group,
    };
    const t = Date.parse(at);
    // After everything that happened before it, and never above the message that began its turn.
    const opener = out.findIndex((it) => it.kind !== 'lanes' && timeOf(it) === turnAt);
    let i = out.findIndex((it, n) => n > opener && Date.parse(timeOf(it)) > t);
    if (i < 0) i = out.length;
    out.splice(i, 0, item);
  }
  return out;
}

/* ---------------- what one lane draws ---------------- */

export type StepKind = 'search' | 'read' | 'edit' | 'run' | 'other' | 'wait';
export const STEP_LABEL: Record<StepKind, string> = {
  search: 'Search',
  read: 'Read',
  edit: 'Edit',
  run: 'Command',
  other: 'Other',
  wait: 'Waiting for you',
};
const STEP_OF: Partial<Record<ToolKind, StepKind>> = {
  search: 'search',
  fetch: 'search',
  read: 'read',
  edit: 'edit',
  delete: 'edit',
  move: 'edit',
  execute: 'run',
};

export interface LaneStep {
  id: string;
  kind: StepKind;
  text: string;
  mono: boolean;
  /** Epoch ms. */
  start: number;
  /** Undefined while it runs. */
  end?: number;
  failed: boolean;
}

/** A session's tool calls as steps on its lane, oldest first, plus a step for each request waiting on the user. */
export function laneSteps(
  items: readonly ChatItem[],
  perms: readonly PermissionRequest[] = [],
  live = true,
): LaneStep[] {
  const steps: LaneStep[] = [];
  const asked = new Set(perms.map((p) => p.toolCallId).filter(Boolean));
  let last = 0;
  for (const it of items) last = Math.max(last, Date.parse(it.at) || 0);
  for (const it of items) {
    if (it.kind !== 'tool' || isTodoTool(it.toolCall)) continue;
    const c = it.toolCall;
    const start = Date.parse(c.startedAt);
    if (Number.isNaN(start)) continue;
    const waiting = c.status === 'awaiting-permission';
    // Its request draws the waiting step.
    if (waiting && asked.has(c.id)) continue;
    const f = formatTool(c.kind, c.title);
    const open = !c.endedAt && live && (waiting || c.status === 'running' || c.status === 'pending');
    const ended = c.endedAt ? Date.parse(c.endedAt) : Number.NaN;
    const end = !Number.isNaN(ended) ? ended : open ? undefined : Math.max(start, last);
    steps.push({
      id: it.id,
      kind: waiting ? 'wait' : (STEP_OF[c.kind] ?? 'other'),
      text: f.text,
      mono: f.mono,
      start,
      ...(end === undefined ? {} : { end: Math.max(start, end) }),
      failed: c.status === 'failed',
    });
  }
  for (const p of perms) {
    const start = Date.parse(p.createdAt);
    if (Number.isNaN(start)) continue;
    steps.push({
      id: p.id,
      kind: 'wait',
      text: p.detail.command ?? p.detail.url ?? p.title,
      mono: !!p.detail.command,
      start,
      failed: false,
    });
  }
  return steps.sort((a, b) => a.start - b.start);
}

export interface Span {
  start: number;
  /** Undefined while the sub-agent works. */
  end?: number;
}

/** From a sub-agent's start to its last sign of work. Archiving touches `updatedAt`, so the transcript decides. */
export function laneSpan(s: SessionSummary, items: readonly ChatItem[]): Span {
  const start = Date.parse(s.createdAt) || 0;
  if (isLive(s)) return { start };
  let end = start;
  for (const it of items) {
    end = Math.max(end, Date.parse(it.at) || 0);
    if (it.kind === 'tool' && it.toolCall.endedAt) end = Math.max(end, Date.parse(it.toolCall.endedAt) || 0);
  }
  return { start, end };
}

/**
 * The time axis of a set of lanes: from the turn's start (or shortly before the first sub-agent, when the lead
 * worked alone for longer than they did) to the last one's end, or now.
 */
export function laneAxis(turnAt: number, spans: readonly Span[], now: number): { from: number; to: number } {
  if (spans.length === 0) return { from: turnAt, to: Math.max(now, turnAt + 1000) };
  const first = Math.min(...spans.map((s) => s.start));
  const end = Math.max(...spans.map((s) => s.end ?? now), first + 1000);
  const lead = Math.min(Math.max(0, first - turnAt), (end - first) * 0.2);
  return { from: first - lead, to: end };
}

/** Round tick positions (ms from the axis start) that give at most six labels. */
export function laneTicks(ms: number): number[] {
  const steps = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 14_400, 43_200, 86_400];
  const s = ms / 1000;
  const step = steps.find((x) => s / x <= 6) ?? Math.ceil(s / 6 / 86_400) * 86_400;
  const out: number[] = [];
  // The last label must not run out of the right edge.
  for (let t = 0; t <= s * 0.95; t += step) out.push(t * 1000);
  return out;
}

/** "0s", "45s", "2m", "1m 30s", "1h 05m": short labels for the axis and a lane's length. */
export function laneTime(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return s % 60 ? `${m}m ${String(s % 60).padStart(2, '0')}s` : `${m}m`;
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`;
}

/** A lane's lamp, in the sidebar's words. */
export function laneTone(s: SessionSummary, waiting: boolean): Tone {
  if (waiting || s.state === 'waiting') return 'need';
  if (isLive(s)) return 'run';
  // Paused on a plan limit: not at work, but not finished either.
  return s.state === 'error' || s.state === 'stopped' || s.state === 'paused' ? 'bad' : '';
}

/** With sessions started through the hub among them, "agents". "3 sub-agents working · 1 needs you", "2 of 3 sub-agents working", "3 sub-agents finished". */
export function lanesTitle(lanes: readonly LaneSession[], waiting: ReadonlySet<string>): string {
  const n = lanes.length;
  const noun = `${lanes.some(({ s }) => s.origin === 'hub') ? 'agent' : 'sub-agent'}${n === 1 ? '' : 's'}`;
  // One that waits for the user is not finished, whatever its state says.
  const live = lanes.filter(({ s }) => isLive(s) || waiting.has(s.id)).length;
  const needs = lanes.filter(({ s }) => laneTone(s, waiting.has(s.id)) === 'need').length;
  const paused = lanes.filter(({ s }) => s.state === 'paused').length;
  const stopped = lanes.filter(({ s }) => laneTone(s, false) === 'bad').length - paused;
  const tail = [
    ...(needs ? [`${needs} need${needs === 1 ? 's' : ''} you`] : []),
    ...(paused ? [`${paused} paused`] : []),
    ...(stopped ? [`${stopped} stopped`] : []),
  ];
  const head = live
    ? live === n
      ? `${n} ${noun} working`
      : `${live} of ${n} ${noun} working`
    : stopped + paused === n
      ? `${n} ${noun}`
      : paused || stopped
        ? `${n - stopped - paused} of ${n} ${noun} finished`
        : `${n} ${noun} finished`;
  return [head, ...tail].join(' · ');
}

/** The lanes shown before "Show all": every one that works or needs the user, then the first others. */
export function capLanes(lanes: readonly LaneSession[], max: number): LaneSession[] {
  if (lanes.length <= max) return [...lanes];
  const live = lanes.filter(({ s }) => isLive(s));
  const rest = lanes.filter(({ s }) => !isLive(s)).slice(0, Math.max(0, max - live.length));
  const keep = new Set([...live, ...rest]);
  return lanes.filter((l) => keep.has(l));
}

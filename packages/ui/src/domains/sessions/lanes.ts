import {
  type ChatItem,
  formatTool,
  INACTIVE_AFTER_MS,
  inactiveSince,
  isTodoTool,
  type PermissionRequest,
  type SessionSummary,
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

/** What the sidebar lists: main sessions and sub-sessions. Never a sub-agent, also not one whose parent is archived or gone. */
export const sidebarSessions = (all: SessionSummary[]): SessionSummary[] => all.filter((s) => !isSubagent(s));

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

/** The agents on the board under a chat. */
export interface LaneBoard {
  /** Changes when a newer turn starts agents: a board folded by hand opens again for new work. */
  id: string;
  /** When the (earliest) turn that started them began: the lead lane starts here. */
  turnAt: string;
  lanes: LaneSession[];
}

const STARTS_AGENT: ReadonlySet<ToolKind> = new Set(['agent', 'other', 'think']);

/** A long title is cut in both places, not at the same letter: is `cut` ("Compare the cha…") the start of it? */
const cutFrom = (title: string, cut: string): boolean =>
  cut.length > 40 && cut.endsWith('…') && title.startsWith(cut.slice(0, -1).trimEnd());

/**
 * The tool calls with the sub-agent each one started, so that its row can open the transcript. Without a
 * child id the titles must match, and one sub-agent answers for one call. Unchanged items keep their identity.
 */
export function linkAgentCalls(items: ChatItem[], lanes: readonly LaneSession[]): ChatItem[] {
  if (lanes.length === 0) return items;
  // Only what this chat's agent started itself: a hub session may have the same title, and a nested sub-agent
  // was started in another transcript.
  const free = new Map(
    lanes.flatMap(({ s, depth }) => (depth === 0 && isSubagent(s) ? [[s.id, s] as const] : [])),
  );
  for (const it of items)
    if (it.kind === 'tool' && it.toolCall.childSessionId) free.delete(it.toolCall.childSessionId);
  return items.map((it) => {
    if (it.kind !== 'tool') return it;
    const c = it.toolCall;
    // ACP agents report the call as "other" or "think": the title decides.
    if (!STARTS_AGENT.has(c.kind) || c.childSessionId) return it;
    if (c.status === 'failed' || c.status === 'awaiting-permission') return it;
    const text = formatTool(c.kind, c.title).text.replace(/^(Sub-agent|Task): /, '');
    const all = [...free.values()];
    const own = all.find((s) => s.title === text) ?? all.find((s) => cutFrom(s.title, text));
    if (!own) return it;
    free.delete(own.id);
    return { ...it, toolCall: { ...c, childSessionId: own.id } };
  });
}

/** When a message took effect: a queued one counts from its delivery. */
const timeOf = (it: ChatItem): string => (it.kind === 'user' && it.sentAt ? it.sentAt : it.at);

/** Still has work to do: it works, waits for the user, or goes on when a plan limit resets. */
const unfinished = (s: SessionSummary, waiting: ReadonlySet<string>): boolean =>
  isLive(s) || s.state === 'paused' || s.state === 'login-needed' || waiting.has(s.id);

/** Archived and without work for 15 minutes: off the board, also in the newest turn. Its chat is kept. */
const goneFrom = (s: SessionSummary, now: number): boolean => {
  const since = s.archived ? inactiveSince(s) : undefined;
  return since !== undefined && now - since >= INACTIVE_AFTER_MS;
};

/** Drops the lanes `keep` refuses, but not one that something kept is nested under. */
function keepLanes(lanes: readonly LaneSession[], keep: (s: SessionSummary) => boolean): LaneSession[] {
  const needed = new Set<string>();
  // From the end: a lane comes after the one that started it.
  for (const { s } of [...lanes].reverse())
    if (needed.has(s.id) || keep(s)) needed.add(s.id).add(s.parentId ?? s.id);
  return lanes.filter(({ s }) => needed.has(s.id));
}

/**
 * The one board a chat shows: the agents of the newest turn that started any, and every agent of an earlier turn
 * that is not finished yet. Archived ones leave it some time after they last worked (`now`).
 */
export function laneBoard(
  items: readonly ChatItem[],
  lanes: readonly LaneSession[],
  waiting: ReadonlySet<string>,
  /** An agent asked for (Back from its transcript): on the board too, until a newer turn starts agents. */
  wanted?: { lane: string; n: number },
  now = Date.now(),
): LaneBoard | undefined {
  // Turns begin at a user message the agent received, or at a turn Claude Code injects (a background task ended, a message came).
  const starts = items
    .filter(
      (it) =>
        (it.kind === 'user' && (!it.delivery || it.delivery === 'sent')) ||
        (it.kind === 'system' && it.code === 'task-notification'),
    )
    .map(timeOf)
    .sort();
  const turns: { at: string; lanes: LaneSession[] }[] = [];
  for (const lane of lanes) {
    const last = turns.at(-1);
    // A nested sub-agent stays with the one that started it.
    if (lane.depth > 0 && last) {
      last.lanes.push(lane);
      continue;
    }
    const { createdAt } = lane.s;
    const at = starts.findLast((t) => Date.parse(t) <= Date.parse(createdAt)) ?? starts[0] ?? createdAt;
    if (last?.at === at) last.lanes.push(lane);
    else turns.push({ at, lanes: [lane] });
  }
  const newest = turns.at(-1);
  if (!newest) return undefined;
  const keep = wanted && Date.parse(newest.lanes[0]?.s.createdAt ?? '') <= wanted.n ? wanted.lane : undefined;
  const shown = turns.flatMap((t) => {
    const kept = keepLanes(
      t.lanes,
      (s) =>
        (s.id === keep && (!goneFrom(s, now) || now - (wanted?.n ?? 0) < INACTIVE_AFTER_MS)) ||
        unfinished(s, waiting) ||
        (t === newest && !goneFrom(s, now)),
    );
    return kept.length ? [{ at: t.at, lanes: kept }] : [];
  });
  if (!shown.length) return undefined;
  return {
    id: `lanes:${newest.lanes[0]?.s.id}`,
    turnAt: (shown[0] ?? newest).at,
    lanes: shown.flatMap((t) => t.lanes),
  };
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
  if (waiting || s.state === 'waiting' || s.state === 'login-needed') return 'need';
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
  const login = lanes.filter(({ s }) => s.state === 'login-needed').length;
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
    : stopped + paused + login === n
      ? `${n} ${noun}`
      : paused || stopped || login
        ? `${n - stopped - paused - login} of ${n} ${noun} finished`
        : `${n} ${noun} finished`;
  return [head, ...tail].join(' · ');
}

/**
 * Is the board open? The user's own choice wins. Otherwise while an agent works or waits for the user, unless the
 * room is needed (`tight`); it folds when all are done.
 */
export const boardOpen = (
  picked: boolean | null | undefined,
  lanes: readonly LaneSession[],
  waiting: ReadonlySet<string>,
  tight = false,
): boolean =>
  picked ?? (!tight && lanes.some(({ s }) => isLive(s) || s.state === 'login-needed' || waiting.has(s.id)));

/** For a short list that scrolls: agents that work, wait or are paused come first, each group in its own order. */
export function unfinishedFirst(lanes: readonly LaneSession[], waiting: ReadonlySet<string>): LaneSession[] {
  const busy = lanes.filter(({ s }) => unfinished(s, waiting));
  return [...busy, ...lanes.filter((l) => !busy.includes(l))];
}

/** The lanes shown before "Show all": every one with work left, then the first others. Keeps the order. */
export function capLanes(
  lanes: readonly LaneSession[],
  max: number,
  waiting: ReadonlySet<string>,
): LaneSession[] {
  if (lanes.length <= max) return [...lanes];
  const busy = lanes.filter(({ s }) => unfinished(s, waiting)).length;
  const keep = new Set(unfinishedFirst(lanes, waiting).slice(0, Math.max(max, busy)));
  return lanes.filter((l) => keep.has(l));
}

import {
  type ChatItem,
  formatTool,
  type PermissionRequest,
  type SessionSummary,
  type ToolKind,
} from '@aieditor/shared';
import { isLive } from './archive.ts';

/**
 * Sub-agents (origin `subagent`) run inside their parent's CLI; sub-sessions (origin `hub`) are sessions of their
 * own. The sidebar stacks both below the session that started them. This file holds the rules that differ: when a
 * sub-agent has a row, whose chat answers its requests, and which step of a chat opens it.
 */
export const isSubagent = (s: Pick<SessionSummary, 'origin'>): boolean => s.origin === 'subagent';

/**
 * Does a session have a row of its own in the sidebar? A sub-agent has one below its parent until it is archived.
 * It is never a row at the top or in the archive, where they would pile up: its step in the chat still opens it.
 */
function hasRow(s: SessionSummary, byId: ReadonlyMap<string, SessionSummary>): boolean {
  const seen = new Set<string>();
  let cur = s;
  while (isSubagent(cur)) {
    const parent = cur.parentId ? byId.get(cur.parentId) : undefined;
    if (cur.archived || !parent || parent.archived || seen.has(cur.id)) return false;
    seen.add(cur.id);
    cur = parent;
  }
  return true;
}

/** A working sub-agent has no process of its own to stop, so it can only be put away once it is finished. */
export const canArchive = (s: Pick<SessionSummary, 'origin' | 'state'>): boolean =>
  !isSubagent(s) || !isLive(s);

/** What the sidebar lists: main sessions, sub-sessions and the sub-agents that have a row. */
export function sidebarSessions(all: SessionSummary[]): SessionSummary[] {
  const byId = new Map(all.map((s) => [s.id, s]));
  return all.filter((s) => hasRow(s, byId));
}

/** `id`, or the nearest session above it that passes `stop`. */
function climb(
  id: string,
  byId: ReadonlyMap<string, SessionSummary>,
  stop: (s: SessionSummary) => boolean,
): string {
  let cur = byId.get(id);
  const seen = new Set<string>();
  while (cur && !stop(cur) && cur.parentId && byId.has(cur.parentId) && !seen.has(cur.id)) {
    seen.add(cur.id);
    cur = byId.get(cur.parentId);
  }
  return cur?.id ?? id;
}

/** The sidebar row that stands for `id`: its own, or the nearest one above a sub-agent without a row. */
export const sidebarAnchor = (id: string, byId: ReadonlyMap<string, SessionSummary>): string =>
  climb(id, byId, (s) => hasRow(s, byId));

/** The session whose CLI runs `id`: itself, or the one a sub-agent runs in. */
export const hostSession = (id: string, byId: ReadonlyMap<string, SessionSummary>): string =>
  climb(id, byId, (s) => !isSubagent(s));

/** Permission requests as the sidebar shows them: on the row that stands for the session that asks. */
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
): { id: string; opens: 'transcript' | 'session' } | undefined {
  const kids = all.filter((s) => s.parentId === id && !s.archived);
  const s = kids.find(isLive) ?? kids.at(-1);
  return s && { id: s.id, opens: isSubagent(s) ? 'transcript' : 'session' };
}

export interface HandedOff {
  s: SessionSummary;
  /** 0: started by the session itself; 1: by one of those, and so on. */
  depth: number;
}

/** Work an agent handed off: its own sub-agents and the sessions it started through the hub. */
const isHandedOff = (s: Pick<SessionSummary, 'origin'>): boolean => isSubagent(s) || s.origin === 'hub';

/** Everything handed off below `id` (archived too: the steps that started them still open them), each under its parent. */
export function handedOff(all: SessionSummary[], id: string): HandedOff[] {
  const kids = new Map<string, SessionSummary[]>();
  for (const s of all) {
    if (!isHandedOff(s) || !s.parentId) continue;
    const list = kids.get(s.parentId);
    if (list) list.push(s);
    else kids.set(s.parentId, [s]);
  }
  const out: HandedOff[] = [];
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
 * hub session among them runs in that session's checkout, so its requests belong to that chat.
 */
export function ownSubagents(agents: readonly HandedOff[], id: string): SessionSummary[] {
  const inside = new Set([id]);
  // A parent comes before what it started.
  return agents.flatMap(({ s }) => {
    if (!isSubagent(s) || !s.parentId || !inside.has(s.parentId)) return [];
    inside.add(s.id);
    return [s];
  });
}

const STARTS_AGENT: ReadonlySet<ToolKind> = new Set(['agent', 'other', 'think']);

/** A long title is cut in both places, not at the same letter: is `cut` ("Compare the cha…") the start of it? */
const cutFrom = (title: string, cut: string): boolean =>
  cut.length > 40 && cut.endsWith('…') && title.startsWith(cut.slice(0, -1).trimEnd());

/**
 * The tool calls with the sub-agent each one started, so that its row can open the transcript. Without a
 * child id the titles must match, and one sub-agent answers for one call. Unchanged items keep their identity.
 */
export function linkAgentCalls(items: ChatItem[], agents: readonly HandedOff[]): ChatItem[] {
  if (agents.length === 0) return items;
  // Only what this chat's agent started itself: a hub session may have the same title, and a nested sub-agent
  // was started in another transcript.
  const free = new Map(
    agents.flatMap(({ s, depth }) => (depth === 0 && isSubagent(s) ? [[s.id, s] as const] : [])),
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

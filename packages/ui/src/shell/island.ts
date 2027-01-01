import type { PermissionRequest, SessionSummary, SpawnRequest } from '@aieditor/shared';
import { isLive } from '../domains/sessions/archive.ts';
import { hostSession, isSubagent } from '../domains/sessions/subagents.ts';

/**
 * What the top bar's status island says while the Agent tab is out of sight. One thing at a time, the most
 * urgent first: someone waits for the user, a session finished, or agents are working.
 */
export interface IslandAsk {
  id: string;
  /** The session to open: for a sub-agent's request the one it runs in, whose chat shows the card. */
  session: SessionSummary;
  /** Set when a sub-agent asks. */
  subagent?: string;
  /** Absent when it can only be answered in the chat: starting another session, a dialog in the terminal. */
  spawn?: boolean;
  perm?: PermissionRequest;
  createdAt: string;
}

export type Island =
  | { state: 'need'; label: string; count: number; asks: IslandAsk[] }
  | { state: 'done'; label: string; count: number; failed: boolean; sessions: SessionSummary[] }
  | { state: 'run'; label: string; count: number; sessions: SessionSummary[] };

/** A replacement request needs its own explicit opening, even when the pill is still in "need". */
export function islandPanelKey(island: Island | null) {
  return island?.state === 'need' ? `need:${island.asks[0]?.id}` : island?.state;
}

export function islandOf({
  sessions,
  perms,
  spawns,
  finished,
}: {
  sessions: SessionSummary[];
  perms: PermissionRequest[];
  spawns: SpawnRequest[];
  /** Sessions that ended a turn since the Agent tab was left and were not looked at yet. */
  finished: ReadonlySet<string>;
}): Island | null {
  const byId = new Map(sessions.map((s) => [s.id, s]));
  const asks: IslandAsk[] = [];
  for (const p of perms) {
    const asker = byId.get(p.sessionId);
    const session = byId.get(hostSession(p.sessionId, byId));
    if (!asker || !session || session.archived) continue;
    asks.push({
      id: p.id,
      session,
      ...(asker === session ? {} : { subagent: asker.title }),
      perm: p,
      createdAt: p.createdAt,
    });
  }
  for (const r of spawns) {
    const session = byId.get(r.parentSessionId);
    // A queued one waits for a free slot, not for the user.
    if (!session || session.archived || r.state === 'queued') continue;
    asks.push({ id: r.id, session, spawn: true, createdAt: r.createdAt });
  }
  // A CLI's own dialog in its terminal (trust this folder?) is no request we can answer here, but it waits too.
  const asked = new Set(asks.map((a) => a.session.id));
  for (const s of sessions) {
    if (
      (s.state !== 'waiting' && s.state !== 'login-needed') ||
      s.archived ||
      isSubagent(s) ||
      asked.has(s.id)
    )
      continue;
    // Waiting only because a sub-session asks: that one is in the list already.
    const shown = (c: SessionSummary) =>
      !c.archived && !isSubagent(c) && (c.state === 'waiting' || c.state === 'login-needed');
    if (sessions.some((c) => c.parentId === s.id && shown(c))) continue;
    if (spawns.some((r) => r.parentSessionId === s.id && r.state === 'queued')) continue;
    asks.push({ id: `wait:${s.id}`, session: s, createdAt: s.updatedAt });
  }
  if (asks.length > 0) {
    asks.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    const first = asks[0] as IslandAsk;
    return {
      state: 'need',
      count: asks.length,
      label: asks.length === 1 ? `Needs you · ${first.session.title}` : `${asks.length} need you`,
      asks,
    };
  }
  const listed = sessions.filter((s) => !s.archived && !isSubagent(s));
  const done = listed.filter((s) => finished.has(s.id) && !isLive(s));
  if (done.length > 0) {
    const failed = done.some((s) => s.state === 'error');
    const word = failed && done.length === 1 ? 'Stopped' : 'Finished';
    return {
      state: 'done',
      count: done.length,
      failed,
      label: done.length === 1 ? `${word} · ${done[0]?.title}` : `${done.length} finished`,
      sessions: done,
    };
  }
  const running = listed.filter(isLive);
  if (running.length === 0) return null;
  return {
    state: 'run',
    count: running.length,
    label: `${running.length} agent${running.length === 1 ? '' : 's'} working`,
    sessions: running,
  };
}

/** Top-level sessions that were working in `before` and ended their turn (sub-sessions report to their parent). */
export function justFinished(before: ReadonlySet<string>, sessions: SessionSummary[]): string[] {
  return sessions
    .filter((s) => !s.parentId && before.has(s.id) && ['idle', 'done', 'error'].includes(s.state))
    .map((s) => s.id);
}

export const workingIds = (sessions: SessionSummary[]): Set<string> =>
  new Set(sessions.filter((s) => !s.parentId && isLive(s)).map((s) => s.id));

import type { PermissionRequest, RecentRepo, SessionSummary } from '@aieditor/shared';
import { isLive } from './archive.ts';
import { below, buildTree } from './list.ts';
import { groupByRepo } from './repoGroups.ts';

export interface SessionVisits {
  baseline: number;
  opened: Readonly<Record<string, number>>;
}

export function pruneVisits(visits: SessionVisits, ids: ReadonlySet<string>): SessionVisits {
  const entries = Object.entries(visits.opened);
  const kept = entries.filter(([id]) => ids.has(id));
  return entries.length === kept.length ? visits : { ...visits, opened: Object.fromEntries(kept) };
}

export const turnFinished = (s: Pick<SessionSummary, 'state'>) => s.state === 'idle' || s.state === 'done';
export const isWorking = (s: SessionSummary) => isLive(s) || (s.state === 'paused' && !!s.usagePause);

type Rank = 0 | 1 | 2 | 3;
interface Attention {
  rank: Rank;
  at: string;
}

export function sessionAttention(s: SessionSummary, visits: SessionVisits, requestAt?: string): Attention {
  if (!s.archived) {
    const unseen = !!s.inactiveAt && Date.parse(s.inactiveAt) > (visits.opened[s.id] ?? visits.baseline);
    // A failure asks for a look; once seen it no longer holds its project at the top.
    if (requestAt || s.state === 'waiting' || s.state === 'login-needed' || (s.state === 'error' && unseen))
      return { rank: 0, at: requestAt ?? s.loginNeededAt ?? s.waitingAt ?? s.inactiveAt ?? s.updatedAt };
    if (turnFinished(s) && s.statusLine !== 'stopped' && s.inactiveAt && unseen)
      return { rank: 1, at: s.inactiveAt };
    if (isWorking(s)) return { rank: 2, at: s.createdAt };
  }
  return { rank: 3, at: s.inactiveAt ?? (turnFinished(s) ? s.updatedAt : '') };
}

function compare(a: Attention, b: Attention): number {
  return (
    a.rank - b.rank || (a.rank === 0 || a.rank === 2 ? a.at.localeCompare(b.at) : b.at.localeCompare(a.at))
  );
}

/** Rank each row with its descendants, then order repository boxes and their roots. */
export function orderByAttention(
  sessions: SessionSummary[],
  repos: RecentRepo[],
  requests: readonly Pick<PermissionRequest, 'sessionId' | 'createdAt'>[],
  visits: SessionVisits,
  taskRepos?: ReadonlySet<string>,
) {
  const pending = new Map<string, string>();
  for (const p of requests) {
    if (!pending.has(p.sessionId) || p.createdAt < (pending.get(p.sessionId) ?? ''))
      pending.set(p.sessionId, p.createdAt);
  }
  const live = sessions.filter((s) => !s.archived);
  const fullTree = buildTree(live);
  const own = new Map(live.map((s) => [s.id, sessionAttention(s, visits, pending.get(s.id))]));
  const ranks = new Map<string, Attention>();
  for (const [id, attention] of own) {
    let best = attention;
    for (const child of below(fullTree, id)) {
      const next = own.get(child.id);
      // A child that finished or failed reports to its parent, not to the user. While one works, so does the parent.
      if (!next || child.state === 'error' || (next.rank !== 0 && next.rank !== 2)) continue;
      if (next.rank === 2 ? best.rank === 1 || best.rank === 3 : compare(next, best) < 0) best = next;
    }
    ranks.set(id, best);
  }
  const groups = groupByRepo(sessions, repos, undefined, taskRepos).map((g) => {
    const tree = buildTree(g.sessions);
    const rank = (s: SessionSummary) => ranks.get(s.id) ?? sessionAttention(s, visits);
    tree.roots.sort((a, b) => {
      const ar = rank(a);
      const br = rank(b);
      return ar.rank === 2 && br.rank === 2 ? a.createdAt.localeCompare(b.createdAt) : compare(ar, br);
    });
    const counts: [number, number, number, number] = [0, 0, 0, 0];
    let paused = 0;
    for (const s of tree.roots) {
      const bucket = rank(s).rank;
      counts[bucket] += 1;
      if (bucket === 2 && s.state === 'paused') paused++;
    }
    return {
      g: { ...g, total: tree.roots.length, needs: counts[0], ready: counts[1], running: counts[2], paused },
      tree,
      rank: tree.roots[0] ? rank(tree.roots[0]).rank : 3,
    };
  });
  groups.sort((a, b) => a.rank - b.rank || a.g.name.localeCompare(b.g.name));
  return { groups, ranks };
}

export function attentionCounts({
  needs,
  ready,
  running,
  paused = 0,
  total,
}: {
  needs: number;
  ready: number;
  running: number;
  paused?: number;
  total: number;
}): string {
  const attention = [
    needs > 0 && `${needs} ${needs === 1 ? 'needs' : 'need'} you`,
    ready > 0 && `${ready} ready`,
  ]
    .filter(Boolean)
    .join(' · ');
  if (!attention && paused > 0)
    return running > paused ? `${running - paused} working · ${paused} paused` : `${paused} paused`;
  return attention || (running > 0 ? `${running} working` : `${total} session${total === 1 ? '' : 's'}`);
}

/** Keep surviving rows in place and attach each new run of rows to its natural predecessor. */
export function mergeOrder<T>(
  previous: readonly string[],
  natural: readonly T[],
  idOf: (item: T) => string,
): T[] {
  const byId = new Map(natural.map((item) => [idOf(item), item]));
  const existing = new Set(previous);
  const leading: T[] = [];
  const after = new Map<string, T[]>();
  let bucket = leading;
  for (const item of natural) {
    const id = idOf(item);
    if (existing.has(id)) {
      bucket = [];
      after.set(id, bucket);
    } else bucket.push(item);
  }
  return leading.concat(
    previous.flatMap((id) => {
      const item = byId.get(id);
      return item === undefined ? [] : [item, ...(after.get(id) ?? [])];
    }),
  );
}

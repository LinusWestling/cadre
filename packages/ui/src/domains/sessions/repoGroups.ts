import type { RecentRepo, SessionSummary } from '@aieditor/shared';
import { repoLabel } from '../../state/repoLabel.ts';
import { isLive } from './archive.ts';
import { sidebarAnchor, sidebarSessions } from './lanes.ts';
import { buildTree, subCounts } from './list.ts';

/** Repository membership and active totals shared by the phone and desktop. Both keep this name order. The desktop orders the parent sessions inside each one. */
export interface RepoGroup {
  repoId: string;
  name: string;
  folder: boolean;
  /** Non-archived sessions of this repository, sub-sessions included; sub-agents are not listed (they are lanes in a chat). */
  sessions: SessionSummary[];
  /** Top-level sessions that are working (or whose children are) and not blocked on the user. */
  running: number;
  /** Top-level sessions that need the user (a pending permission, here or below). */
  needs: number;
  /** All top-level sessions. */
  total: number;
  /** Of `sessions`, how many are working or waiting on the user, themselves or through their sub-agents (the counter's first number). */
  active: number;
  /** Latest activity, for ordering. */
  updatedAt: string;
}

/** The heading's count text, shown only while the group is folded: "1 running · 1 needs you", or "3 sessions". */
export function countsText(g: Pick<RepoGroup, 'running' | 'needs' | 'total'>): string {
  const parts = [
    ...(g.running > 0 ? [`${g.running} running`] : []),
    ...(g.needs > 0 ? [`${g.needs} needs you`] : []),
  ];
  if (parts.length > 0) return parts.join(' · ');
  return `${g.total} session${g.total === 1 ? '' : 's'}`;
}

/** The heading's counter: active sessions over every non-archived one, "1/4". */
export const counterText = (g: Pick<RepoGroup, 'active' | 'sessions'>) => `${g.active}/${g.sessions.length}`;

/**
 * Group sessions by repository. `perms` is the set of session ids with a pending permission. A repository that is
 * not in `repos` is still grouped (named "Unknown repository").
 */
export function groupByRepo(
  sessions: SessionSummary[],
  repos: RecentRepo[],
  perms: ReadonlySet<string> = new Set(),
  taskRepos?: ReadonlySet<string>,
): RepoGroup[] {
  const byRepo = new Map<string, SessionSummary[]>();
  for (const s of sessions) {
    if (s.archived) continue;
    byRepo.set(s.repoId, [...(byRepo.get(s.repoId) ?? []), s]);
  }
  for (const id of taskRepos ?? []) if (!byRepo.has(id)) byRepo.set(id, []);
  const info = new Map(repos.map((r) => [r.id, r]));
  const groups: RepoGroup[] = [];
  for (const [repoId, list] of byRepo) {
    const shown = sidebarSessions(list);
    if (shown.length === 0 && !taskRepos?.has(repoId)) continue;
    const tree = buildTree(list);
    // A sub-agent whose session is archived or gone is a root here, but has no row and no count.
    const roots = sidebarSessions(tree.roots);
    const byId = new Map(list.map((s) => [s.id, s]));
    const busy = new Set(list.filter(isLive).map((s) => sidebarAnchor(s.id, byId)));
    let running = 0;
    let needs = 0;
    for (const root of roots) {
      const c = subCounts(tree, root.id, perms);
      const blocked =
        root.state === 'waiting' || root.state === 'login-needed' || perms.has(root.id) || c.needs;
      if (blocked) needs += 1;
      else if (isLive(root) || c.active > 0) running += 1;
    }
    const r = info.get(repoId);
    groups.push({
      repoId,
      name: r ? repoLabel(r, repos) : 'Unknown repository',
      folder: r?.kind === 'folder',
      sessions: shown,
      running,
      needs,
      total: roots.length,
      active: shown.filter((s) => busy.has(s.id)).length,
      updatedAt:
        list
          .map((s) => s.updatedAt)
          .sort()
          .at(-1) ?? '',
    });
  }
  return groups.sort((a, b) => a.name.localeCompare(b.name) || a.repoId.localeCompare(b.repoId));
}

/** The counter's colour: something here waits on the user, something works, or nothing does. */
export const counterTone = (
  g: Pick<RepoGroup, 'needs' | 'active'> | undefined,
): 'need' | 'run' | undefined => (g && g.needs > 0 ? 'need' : g && g.active > 0 ? 'run' : undefined);

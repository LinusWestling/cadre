import type { RecentRepo, SessionSummary } from '@aieditor/shared';

/** The projects whose name or path holds every word typed in the project menu's filter, name matches first. */
export function matchRepos(
  repos: readonly RecentRepo[],
  query: string,
  labelOf: (r: RecentRepo) => string,
): RecentRepo[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const has = (text: string) => words.every((w) => text.toLowerCase().includes(w));
  const named = repos.filter((r) => has(labelOf(r)));
  return [...named, ...repos.filter((r) => !named.includes(r) && has(`${labelOf(r)} ${r.path}`))];
}

/**
 * The repository a new session starts in: the user's pick while it is still known (the + on a repository
 * heading picks that one). Otherwise the general + starts empty so the user chooses, unless there is only one.
 */
export function draftRepoId(picked: string | null, repos: readonly RecentRepo[]): string | undefined {
  if (picked && repos.some((r) => r.id === picked)) return picked;
  const items = repos.filter((r) => !r.hidden);
  return items.length === 1 ? items[0]?.id : undefined;
}

/** Repositories where a top-level session is working: a new session there starts in its own worktree. */
export function busyRepoIds(sessions: readonly SessionSummary[]): Set<string> {
  return new Set(
    sessions
      .filter(
        (s) => s.origin !== 'subagent' && !s.archived && ['running', 'waiting', 'starting'].includes(s.state),
      )
      .map((s) => s.repoId),
  );
}

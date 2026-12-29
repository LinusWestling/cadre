import { git } from '../git/runner.ts';

/** One checkout of a repository, as `git worktree list --porcelain` reports it. */
export interface Checkout {
  path: string;
  head: string | null;
  /** Short branch name, or null when detached. */
  branch: string | null;
  locked: boolean;
  lockReason?: string;
  bare: boolean;
  prunable: boolean;
}

/** Parse `git worktree list --porcelain`. The first entry is the main checkout. */
export function parseWorktreePorcelain(out: string): Checkout[] {
  const entries: Checkout[] = [];
  let cur: Checkout | null = null;
  for (const line of out.split('\n')) {
    if (line.startsWith('worktree ')) {
      cur = { path: line.slice(9), head: null, branch: null, locked: false, bare: false, prunable: false };
      entries.push(cur);
      continue;
    }
    if (!cur) continue;
    if (line.startsWith('HEAD ')) cur.head = line.slice(5);
    else if (line.startsWith('branch ')) cur.branch = line.slice(7).replace(/^refs\/heads\//, '');
    else if (line === 'locked' || line.startsWith('locked ')) {
      cur.locked = true;
      if (line.length > 7) cur.lockReason = line.slice(7);
    } else if (line === 'bare') cur.bare = true;
    else if (line === 'prunable' || line.startsWith('prunable ')) cur.prunable = true;
  }
  return entries;
}

/**
 * Every checkout of the repository at `repoPath` (main first, then linked worktrees), with paths as
 * git prints them. Throws GitError when git fails (not a repository); callers choose their fallback.
 */
export async function listCheckouts(repoPath: string): Promise<Checkout[]> {
  return parseWorktreePorcelain(await git(repoPath, ['worktree', 'list', '--porcelain']));
}

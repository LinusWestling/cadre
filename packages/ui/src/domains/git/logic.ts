import type { ClientRole } from '@aieditor/shared';
import { samePath } from '../../state/checkout.ts';

/** Native folder picking and repo.open are available to the desktop client only. */
export const canOpenFolder = (role: ClientRole | null): boolean => role === 'desktop';

/**
 * Last path segment, on either separator (Windows, D19); a directory entry (`app/`) keeps its trailing slash so it
 * never reads as empty.
 */
export const baseName = (p: string): string => {
  const dir = /[\\/]$/.test(p);
  const t = dir ? p.slice(0, -1) : p;
  return t.slice(Math.max(t.lastIndexOf('/'), t.lastIndexOf('\\')) + 1) + (dir ? p.slice(-1) : '');
};

/** Parent folder of a repo-relative path; `.` at the top. */
export const dirName = (p: string): string => {
  const t = p.endsWith('/') ? p.slice(0, -1) : p;
  return t.includes('/') ? t.slice(0, t.lastIndexOf('/')) : '.';
};

/**
 * The branch checked out where a session works: the worktree at `worktreePath` (the main checkout included).
 * `undefined` while that checkout is not in the list; `null` when its HEAD is detached.
 */
export function checkoutBranch(
  worktrees: readonly { path: string; branch: string | null }[],
  worktreePath: string,
): string | null | undefined {
  const w = worktrees.find((x) => samePath(x.path, worktreePath));
  return w ? w.branch : undefined;
}

export interface BranchRow {
  name: string;
  current: boolean;
  /** Checked out in another worktree (a session's own checkout, usually). */
  inWorktree: boolean;
}

/**
 * The read-only branch list under a session's branch pill: local branches only, the session's own branch first
 * (marked current), then the most recently committed, then by name.
 */
export function branchRows(
  branches: readonly {
    name: string;
    remote: boolean;
    worktreePath?: string;
    lastCommit?: { date: string };
  }[],
  current: string | null | undefined,
): BranchRow[] {
  return branches
    .filter((b) => !b.remote)
    .map((b) => ({ b, cur: b.name === current }))
    .sort(
      (x, y) =>
        Number(y.cur) - Number(x.cur) ||
        (y.b.lastCommit?.date ?? '').localeCompare(x.b.lastCommit?.date ?? '') ||
        x.b.name.localeCompare(y.b.name),
    )
    .map(({ b, cur }) => ({ name: b.name, current: cur, inWorktree: !cur && !!b.worktreePath }));
}

/** null means GitHub answered successfully and a PR could appear later. */
export const pollPullRequest = (data: unknown, loading: boolean) => !loading && data !== undefined;

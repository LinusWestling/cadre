import type { RepoInfo } from '@aieditor/shared';

/**
 * Which checkout Code review and Preview show. A session may work in a copy of its own (a git worktree), so those
 * screens follow the session that is open in the chat instead of always showing the repository's main checkout.
 */
export interface Checkout {
  /** Where the session works. */
  path: string;
  /** That checkout, once it has been looked up. */
  info?: RepoInfo;
  /** The branch it was made from, when known. */
  base?: string;
  /** It is not there any more: the repository itself is shown instead, and the screen says so. */
  gone?: boolean;
}

export const samePath = (a: string, b: string): boolean =>
  a.replace(/[\\/]+$/, '') === b.replace(/[\\/]+$/, '');

/** The chat that is open works at `path` (none: no chat is open). Null: the repository itself is what to show. */
export function followPath(
  cur: Checkout | null,
  home: RepoInfo | null,
  path: string | null,
): Checkout | null {
  if (!home || !path || home.kind === 'folder' || samePath(path, home.path)) return null;
  // Already there: keep what was looked up. One that was gone is looked for again.
  return cur && !cur.gone && samePath(cur.path, path) ? cur : { path };
}

/**
 * The user points Code review at a checkout by hand. One of the open repository is shown without leaving that
 * repository, so the chat stays where it is; anything else (`null`) means opening another repository.
 */
export function showIn(
  home: RepoInfo | null,
  r: RepoInfo,
  base?: string,
): { checkout: Checkout | null } | null {
  if (!home || home.kind === 'folder' || !samePath(home.mainPath, r.mainPath)) return null;
  if (r.id === home.id) return { checkout: null };
  return { checkout: { path: r.path, info: r, ...(base ? { base } : {}) } };
}

/** What Code review and Preview show. `pending`: still being looked up, so nothing may be shown in its place. */
export function viewOf(
  home: RepoInfo | null,
  c: Checkout | null,
  previewRepo: RepoInfo | null = null,
): { repo: RepoInfo | null; pending: boolean } {
  if (previewRepo) return { repo: previewRepo, pending: false };
  if (!c || c.gone) return { repo: home, pending: false };
  return c.info ? { repo: c.info, pending: false } : { repo: home, pending: true };
}

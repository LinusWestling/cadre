import { APP_NAME } from '@aieditor/shared';
import type { GroupFolds } from '../../domains/sessions/logic.ts';
import type { RepoGroup } from '../../domains/sessions/repoGroups.ts';

/* Which repository groups of the sidebar are folded; the groups themselves are in domains/sessions/repoGroups.ts. */

/** Is something going on in this group (so it opens by default)? */
export const isActiveGroup = (g: Pick<RepoGroup, 'running' | 'needs'>) => g.running > 0 || g.needs > 0;

/**
 * Is the group folded? A recorded fold (`folds`: a click, or the reveal for a session selected from
 * elsewhere) wins; otherwise a group folds when nothing in it is active, except the repository the window is
 * in. The selected session never forces a group open: useSidebarState reveals its group once, and a click on
 * the heading collapses it again.
 */
export function isFolded(
  g: RepoGroup,
  folds: GroupFolds,
  opts: { current?: string | undefined } = {},
): boolean {
  const f = folds[g.repoId];
  if (f) return !f.open;
  return !isActiveGroup(g) && g.repoId !== opts.current;
}

/* Which repository groups the user folded or opened by hand, kept per repository across restarts. */
const FOLD_KEY = `${APP_NAME}.sessions.repoFold`;
export function readRepoFolds(): Record<string, boolean> {
  try {
    const v = JSON.parse(localStorage.getItem(FOLD_KEY) ?? '{}') as unknown;
    if (!v || typeof v !== 'object' || Array.isArray(v)) return {};
    return Object.fromEntries(Object.entries(v).filter(([, x]) => typeof x === 'boolean')) as Record<
      string,
      boolean
    >;
  } catch {
    return {};
  }
}
export function writeRepoFolds(folds: Readonly<Record<string, boolean>>): void {
  try {
    localStorage.setItem(FOLD_KEY, JSON.stringify(folds));
  } catch {}
}

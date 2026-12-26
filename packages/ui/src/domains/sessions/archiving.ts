import type { SessionSummary } from '@aieditor/shared';
import { below, buildTree } from './list.ts';

/**
 * What an archive takes along, parents first. The daemon also archives every session below a target, but
 * unarchiving restores only the one it is given, so Undo has to name them all.
 */
export function archiveSet(all: SessionSummary[], targets: SessionSummary[]): string[] {
  const tree = buildTree(all);
  const ids = targets.flatMap((t) => [t, ...below(tree, t.id)]).filter((s) => !s.archived);
  return [...new Set(ids.map((s) => s.id))];
}

/** Call `one` for each id in order and stop at the first failure, so what went is known. */
export async function eachUntilError<T>(
  items: readonly T[],
  one: (item: T) => Promise<unknown>,
): Promise<{ done: T[]; error?: string }> {
  const done: T[] = [];
  for (const item of items) {
    try {
      await one(item);
    } catch (e) {
      return { done, error: e instanceof Error ? e.message : String(e) };
    }
    done.push(item);
  }
  return { done };
}

/** What the toast says about an archive, whole or stopped halfway. */
export function archivedText(targets: Pick<SessionSummary, 'title'>[], done: number, error?: string): string {
  if (error) return done ? `Archived ${done} of ${targets.length} sessions. ${error}` : error;
  const [only] = targets;
  return targets.length === 1 && only ? `Archived “${only.title}”` : `Archived ${done} sessions`;
}

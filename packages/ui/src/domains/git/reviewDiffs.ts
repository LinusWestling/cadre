import type { GitDiffFile } from '@aieditor/shared';
import type { ApiClient } from '../../api/client.ts';

export type CommitPair = { from: string | null; to: string };
export type DiffSide = 'unstaged' | 'staged' | 'base';
export type DiffTarget = { side: DiffSide; path: string; oldPath?: string };
export type DiffResult = GitDiffFile | Error | undefined;
export type DiffBatch = { side: DiffSide; results: Map<string, DiffResult> };

const batchSize = 24;

/** One checkout and status revision. Start with the requested patch. Thereafter one
 * background batch can run alongside a foreground read. Skip intermediate selections
 * during rapid navigation, but keep their patches in the normal background order. */
export function reviewDiffs(
  api: Pick<ApiClient, 'call'>,
  repoId: string,
  base: string | CommitPair | null,
  targets: DiffTarget[],
  publish: (batch: DiffBatch, priority: boolean) => void,
) {
  const pending = new Map<string, DiffTarget>();
  const key = (t: DiffTarget) => `${t.side}\0${t.path}`;
  for (const t of targets) pending.set(key(t), t);
  let live = true;
  let priority: DiffTarget | undefined;
  const urgent = new Set<DiffTarget>();
  let background = false;
  let started = false;

  async function load(group: DiffTarget[], fast: boolean) {
    const first = group[0]!;
    const side = first.side;
    if (fast) urgent.add(first);
    else background = true;
    const paths = group.flatMap((t) => (t.oldPath ? [t.path, t.oldPath] : [t.path]));
    const results = new Map<string, DiffResult>();
    try {
      const files = await api.call('git.diff', {
        repoId,
        ...(side === 'staged'
          ? { staged: true }
          : side !== 'base'
            ? {}
            : typeof base === 'string'
              ? { base }
              : { compare: base! }),
        ...(paths.length === 1 ? { path: paths[0] } : { paths }),
      });
      const byPath = new Map(files.map((f) => [f.path, f]));
      for (const t of group) results.set(t.path, byPath.get(t.path));
    } catch (error) {
      for (const t of group) results.set(t.path, error instanceof Error ? error : new Error(String(error)));
    }
    if (!live) return;
    if (fast) urgent.delete(first);
    else background = false;
    for (const t of group) {
      // A file promoted out of an in-flight batch belongs to its newer single-file read.
      if (urgent.has(t) || !pending.delete(key(t))) results.delete(t.path);
    }
    if (results.size) publish({ side, results }, fast);
    started = true;
    pump();
  }

  function pump() {
    if (!live) return;
    if (priority && pending.has(key(priority)) && !urgent.has(priority) && urgent.size < 2)
      void load([priority], true);
    if (background || (urgent.size && !started)) return;
    const group: DiffTarget[] = [];
    for (const t of pending.values()) {
      if (urgent.has(t) || (group[0] && group[0].side !== t.side)) continue;
      group.push(t);
      if (group.length >= batchSize) break;
    }
    if (group.length) void load(group, false);
  }

  return {
    select(target: DiffTarget | null) {
      priority = target ? pending.get(key(target)) : undefined;
      pump();
    },
    stop() {
      live = false;
    },
  };
}

import { startTransition, useEffect, useMemo, useRef, useState } from 'react';
import { useMedia } from '../../design/hooks/useMedia.ts';
import {
  type CommitPair,
  type DiffResult,
  type DiffTarget,
  reviewDiffs,
} from '../../domains/git/reviewDiffs.ts';
import { useApp } from '../../state/app.tsx';

export function useNarrow(maxWidth = 1080): boolean {
  return useMedia(`(max-width: ${maxWidth}px)`);
}

function empty(key: string) {
  return {
    key,
    staged: new Map<string, DiffResult>(),
    unstaged: new Map<string, DiffResult>(),
    base: new Map<string, DiffResult>(),
  };
}

/** Selection changes only reprioritize the active load. New revisions and hidden tabs retire it. */
export function useDiffSet(
  targets: DiffTarget[],
  selected: DiffTarget | null,
  base: string | CommitPair | null,
  sig: string,
  fsTick: number,
) {
  const { api, conn, repo } = useApp();
  const repoId = repo?.id;
  // Keep the visible patch during content-only refreshes in the same checkout.
  const key = useMemo(
    () => JSON.stringify([repoId, base, sig, conn, targets]),
    [repoId, base, sig, conn, targets],
  );
  const [state, setState] = useState(() => empty(key));
  const queue = useRef<ReturnType<typeof reviewDiffs> | null>(null);
  // Re-selecting a commit creates a new pair object with the same endpoints. Both effects
  // must use the same value key, or the new queue can be left without its first selection.
  // biome-ignore lint/correctness/useExhaustiveDependencies: key includes base and every target and its side.
  useEffect(() => {
    if (!repoId || conn !== 'open' || !targets.length) return;
    const load = reviewDiffs(api, repoId, base, targets, ({ side, results }, priority) => {
      const commit = () =>
        setState((old) => {
          const current = old.key === key ? old : empty(key);
          const files = new Map(current[side]);
          for (const [path, f] of results) files.set(path, f);
          return { ...current, [side]: files };
        });
      if (priority) commit();
      else startTransition(commit);
    });
    queue.current = load;
    return () => {
      load.stop();
      queue.current = null;
    };
  }, [key, fsTick, api, repoId, conn]);
  const path = selected?.path,
    side = selected?.side;
  // biome-ignore lint/correctness/useExhaustiveDependencies: a fresh queue also needs its first selection.
  useEffect(() => {
    queue.current?.select(path && side ? { path, side } : null);
  }, [key, fsTick, path, side, api]);
  return state.key === key ? state : empty(key);
}

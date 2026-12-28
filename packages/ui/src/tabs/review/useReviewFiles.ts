import type { GitStatus } from '@aieditor/shared';
import { useMemo, useState } from 'react';
import { useEvent } from '../../api/hooks.ts';
import { useBaseDiffList } from '../../domains/git/data.ts';
import type { DiffTarget } from '../../domains/git/reviewDiffs.ts';
import { treeOrder } from '../../domains/git/tree.ts';
import { useApp } from '../../state/app.tsx';
import type { ReviewOpen } from '../../state/reviewLink.ts';
import { changedFiles, changeTargets } from './changes.ts';
import {
  keepSelection,
  type ReviewItem,
  requested,
  requestedBase,
  type Selection,
  type Sidebar,
} from './selection.ts';
import { useDiffSet } from './useDiffSet.ts';
import { stateClass, stateLetter } from './util.ts';

/**
 * What the review tab lists and diffs: unstaged, staged and base diffs (reloaded when the status or a file on
 * disk changes), the changed files under the filter, and `items`, the order J/K walk: exactly the order the
 * list shows (tree order, or flat A→Z).
 */
export function useReviewFiles(
  status: GitStatus | undefined,
  confirmed: GitStatus | undefined,
  o: {
    sidebar: Sidebar;
    baseRef: string | null;
    fileView: 'tree' | 'list';
    filter: string;
    sel: Selection | null;
    want: ReviewOpen | null;
  },
) {
  const { repo } = useApp();
  const [fsTick, setFsTick] = useState(0);
  const bumpFs = () => setFsTick((t) => t + 1);
  useEvent('fs.changed', (e) => e.repoId === repo?.id && bumpFs());

  const sig = useMemo(
    () => JSON.stringify([confirmed?.branch.oid, confirmed?.entries]),
    [confirmed?.branch.oid, confirmed?.entries],
  );
  const compare = o.sidebar === 'base' ? o.baseRef : null;
  const base = useBaseDiffList(compare, `${fsTick}:${sig}`);
  const baseFiles = base.data;
  const source = useMemo(() => changedFiles(confirmed?.entries ?? [], ''), [confirmed?.entries]);
  const all = useMemo(
    () => (status?.entries === confirmed?.entries ? source : changedFiles(status?.entries ?? [], '')),
    [status?.entries, confirmed?.entries, source],
  );
  const fq = o.sidebar === 'changes' ? o.filter.trim().toLowerCase() : '';
  const changes = useMemo(() => (fq ? all.filter((f) => f.path.toLowerCase().includes(fq)) : all), [all, fq]);
  const changeByPath = useMemo(() => new Map(changes.map((item) => [item.path, item])), [changes]);
  const { sidebar, fileView } = o;
  const items = useMemo((): readonly ReviewItem[] => {
    if (sidebar !== 'base') return fileView === 'tree' ? treeOrder(changes) : changes;
    const files = [...(baseFiles ?? [])];
    const ordered =
      fileView === 'tree' ? treeOrder(files) : files.sort((a, b) => a.path.localeCompare(b.path));
    return ordered.map((f) => ({
      path: f.path,
      side: 'base' as const,
      letter: stateLetter(f.status),
      cls: stateClass(f.status),
    }));
  }, [sidebar, baseFiles, changes, fileView]);

  // Never query a predicted index. Keep the last real patch visible until
  // the write returns, then load the new side from the confirmed revision.
  const targets = useMemo(() => {
    const list: DiffTarget[] = [];
    if (!confirmed || confirmed.repoId !== repo?.id || confirmed.operation || confirmed.counts.conflicted)
      return list;
    if (sidebar === 'base') {
      for (const { path, oldPath } of baseFiles ?? []) list.push({ side: 'base', path, oldPath });
    } else if (sidebar === 'changes') {
      return changeTargets(source);
    }
    return list;
  }, [confirmed, repo?.id, sidebar, baseFiles, source]);

  // A cross-tab request is available before the selection effect runs.
  const want = o.want && 'paths' in o.want ? o.want : null;
  const wanted =
    want && (sidebar === 'changes' ? requested(want, changeByPath) : requestedBase(want.paths, items));
  const selected = wanted ?? keepSelection(items, o.sel, sidebar, changeByPath);
  const diskSide = (sel: Selection | null) => {
    if (!sel || sel.side === 'base' || source === all) return sel;
    const entry = source.find((c) => c.path === sel.path);
    return entry && !entry[sel.side] ? { path: sel.path, side: entry.side } : sel;
  };
  const diffs = useDiffSet(targets, diskSide(selected), compare, sig, fsTick);
  const displaySel = diskSide(o.sel);
  const result = displaySel ? diffs[displaySel.side].get(displaySel.path) : undefined;
  return {
    displaySel,
    staged: diffs.staged,
    unstaged: diffs.unstaged,
    baseFiles,
    baseDiffs: diffs.base,
    fq,
    changes,
    changeByPath,
    items,
    file: result instanceof Error ? undefined : result,
    error: result instanceof Error ? result : base.error,
    loading: !!(compare && base.loading) || !!(displaySel && !diffs[displaySel.side].has(displaySel.path)),
    bumpFs,
  };
}

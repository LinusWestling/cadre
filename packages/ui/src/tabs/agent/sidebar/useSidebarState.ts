import type { SessionSummary } from '@aieditor/shared';
import { useEffect, useMemo, useRef, useState } from 'react';
import { usePref } from '../../../design/hooks/usePref.ts';
import { finishedRows } from '../../../domains/sessions/lanes.ts';
import {
  type GroupFolds,
  groupFoldsOnSelect,
  groupFoldsOnToggle,
  groupOpen,
} from '../../../domains/sessions/logic.ts';
import { readRepoFolds, writeRepoFolds } from '../scope.ts';
import { COLLAPSED_KEY, parseCollapsed } from './layout.ts';

/** The Archived group's id in the fold record. */
const ARCHIVED = 'archived';

/** Stored "folded" choices (per repository) as folds. */
const repoFoldsOf = (stored: Readonly<Record<string, boolean>>): GroupFolds =>
  Object.fromEntries(
    Object.entries(stored).map(([id, folded]) => [id, { open: !folded, revealedFor: null }]),
  );

/**
 * What the user opened and closed in the sessions sidebar: folded repository groups and folded parents
 * (both kept across restarts), unfolded "finished" groups, the archived section and the filter. Every group
 * follows one rule: a click decides, a session selected from elsewhere reveals its groups once and never
 * locks them open.
 */
export function useSidebarState(selected: string | null, byId: ReadonlyMap<string, SessionSummary>) {
  /* Which groups hold the selected session: its repository heading, the parents above it, the "finished"
     folds it sits in, the Archived group. A new selection reveals them once; a click still collapses them. */
  const holding = useMemo(() => {
    const repo = new Set<string>();
    const parents = new Set<string>();
    const finished = new Set<string>();
    const archived = new Set<string>();
    const s = selected ? byId.get(selected) : undefined;
    if (s) {
      if (s.archived) archived.add(ARCHIVED);
      else repo.add(s.repoId);
      const all = [...byId.values()];
      let a: SessionSummary | undefined = s;
      while (a) {
        const cur = a;
        const parentId = cur.parentId;
        if (!parentId) break;
        parents.add(parentId);
        const parent = byId.get(parentId);
        // "finished" folds only exist under a parent that is not archived itself.
        if (parent && !parent.archived && finishedRows(all, parent.id).some((c) => c.id === cur.id))
          finished.add(parent.id);
        a = parent;
      }
    }
    return { repo, parents, finished, archived };
  }, [selected, byId]);

  /* repository groups (choice kept per repo across restarts; reveals are not stored) */
  const [repoFolds, setRepoFolds] = useState<GroupFolds>(() => repoFoldsOf(readRepoFolds()));
  useEffect(() => {
    setRepoFolds((cur) => groupFoldsOnSelect(cur, holding.repo, selected));
  }, [holding, selected]);
  const toggleGroup = (id: string, shown: boolean) => {
    setRepoFolds((cur) => groupFoldsOnToggle(cur, id, shown, holding.repo, selected));
    writeRepoFolds({ ...readRepoFolds(), [id]: shown });
  };

  /* folded parents (choice kept per session across restarts) */
  const [rawCollapsed, setRawCollapsed] = usePref(COLLAPSED_KEY, '[]');
  const [kidFolds, setKidFolds] = useState<GroupFolds>(() =>
    Object.fromEntries(
      [...parseCollapsed(rawCollapsed)].map((id) => [id, { open: false, revealedFor: null }]),
    ),
  );
  useEffect(() => {
    setKidFolds((cur) => groupFoldsOnSelect(cur, holding.parents, selected));
  }, [holding, selected]);
  const kidsOpen = (id: string) => groupOpen(kidFolds, id, true);
  const toggleKids = (id: string, open?: boolean) => {
    const shown = groupOpen(kidFolds, id, true);
    const want = open ?? !shown;
    if (want === shown) return;
    setKidFolds((cur) => groupFoldsOnToggle(cur, id, shown, holding.parents, selected));
    const next = parseCollapsed(rawCollapsed);
    if (want) next.delete(id);
    else next.add(id);
    setRawCollapsed(JSON.stringify([...next]));
  };

  /* unfolded "finished" groups, per parent */
  const [finFolds, setFinFolds] = useState<GroupFolds>({});
  useEffect(() => {
    setFinFolds((cur) => groupFoldsOnSelect(cur, holding.finished, selected));
  }, [holding, selected]);
  const finOpen = (id: string) => groupOpen(finFolds, id, false);
  const toggleFinished = (id: string) =>
    setFinFolds((cur) => groupFoldsOnToggle(cur, id, groupOpen(cur, id, false), holding.finished, selected));

  /* archived section */
  const [archFolds, setArchFolds] = useState<GroupFolds>({});
  useEffect(() => {
    setArchFolds((cur) => groupFoldsOnSelect(cur, holding.archived, selected));
  }, [holding, selected]);
  const toggleArchived = () =>
    setArchFolds((cur) =>
      groupFoldsOnToggle(cur, ARCHIVED, groupOpen(cur, ARCHIVED, false), holding.archived, selected),
    );
  /** Archived sessions ticked for deletion; null when not selecting. */
  const [picked, setPicked] = useState<ReadonlySet<string> | null>(null);
  const togglePick = (id: string) =>
    setPicked((cur) => {
      const next = new Set(cur);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  /* filter */
  const [filterOpen, setFilterOpen] = useState(false);
  const [query, setQuery] = useState('');
  const q = filterOpen ? query.trim().toLowerCase() : '';
  const searchBtn = useRef<HTMLButtonElement>(null);
  const closeFilter = () => {
    setFilterOpen(false);
    setQuery('');
    searchBtn.current?.focus();
  };

  return {
    repoFolds,
    toggleGroup,
    /** Does this parent's row show its children? */
    kidsOpen,
    toggleKids,
    /** Does this parent's "finished" fold show its sessions? */
    finOpen,
    toggleFinished,
    /** The Archived group shows its rows; the heading toggles it whatever is selected. */
    archivedOpen: groupOpen(archFolds, ARCHIVED, false),
    toggleArchived,
    picked,
    setPicked,
    togglePick,
    filter: { open: filterOpen, setOpen: setFilterOpen, query, setQuery, close: closeFilter, searchBtn },
    /** The active filter text, lower-cased; '' when the filter is closed or empty. */
    q,
  };
}

export type SidebarState = ReturnType<typeof useSidebarState>;

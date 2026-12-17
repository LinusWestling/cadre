import type { SessionSummary } from '@aieditor/shared';
import { useEffect, useMemo, useRef, useState } from 'react';
import { usePref } from '../../../design/hooks/usePref.ts';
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
 * (both kept across restarts), the archived section and the filter. A click decides each repository
 * fold. Navigating to a session reveals its parent rows and the Archived section once.
 */
export function useSidebarState(selected: string | null, byId: ReadonlyMap<string, SessionSummary>) {
  /* A new selection reveals the parents and Archived group once. An explicit repository fold wins. */
  const holding = useMemo(() => {
    const parents = new Set<string>();
    const archived = new Set<string>();
    const s = selected ? byId.get(selected) : undefined;
    if (s) {
      if (s.archived) archived.add(ARCHIVED);
      let a: SessionSummary | undefined = s;
      while (a) {
        const parentId: string | undefined = a.parentId;
        if (!parentId) break;
        parents.add(parentId);
        a = byId.get(parentId);
      }
    }
    return { parents, archived };
  }, [selected, byId]);

  /* Repository folds are kept across restarts. */
  const [repoFolds, setRepoFolds] = useState<GroupFolds>(() => repoFoldsOf(readRepoFolds()));
  const toggleGroup = (id: string, shown: boolean) => {
    setRepoFolds((cur) => ({ ...cur, [id]: { open: !shown, revealedFor: null } }));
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

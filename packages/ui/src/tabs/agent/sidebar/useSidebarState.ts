import type { SessionSummary } from '@aieditor/shared';
import { useEffect, useMemo, useRef, useState } from 'react';
import { usePref } from '../../../design/hooks/usePref.ts';
import { finishedChildren } from '../../../domains/sessions/archive.ts';
import {
  type GroupFolds,
  groupFoldsOnSelect,
  groupFoldsOnToggle,
  groupOpen,
} from '../../../domains/sessions/logic.ts';
import { readRepoFolds, writeRepoFolds } from '../scope.ts';
import { EXPANDED_KEY, parseExpanded } from './layout.ts';

/** Stored "folded" choices (per repository) as folds. */
const repoFoldsOf = (
  stored: Readonly<Record<string, boolean>>,
  holding: ReadonlySet<string>,
  selected: string | null,
): GroupFolds =>
  Object.fromEntries(
    Object.entries(stored).map(([id, folded]) => [
      id,
      { open: !folded, revealedFor: holding.has(id) ? selected : null },
    ]),
  );

function sessionGroups(selected: string | null, byId: ReadonlyMap<string, SessionSummary>) {
  const repo = new Set<string>();
  const parents = new Set<string>();
  const finished = new Set<string>();
  const s = selected ? byId.get(selected) : undefined;
  if (s) {
    if (!s.archived) repo.add(s.repoId);
    const all = [...byId.values()];
    let a: SessionSummary | undefined = s;
    while (a) {
      const cur = a;
      const parentId = cur.parentId;
      if (!parentId || parents.has(parentId)) break;
      parents.add(parentId);
      const parent = byId.get(parentId);
      // "finished" folds only exist under a parent that is not archived itself.
      if (parent && !parent.archived && finishedChildren(all, parent.id).some((c) => c.id === cur.id))
        finished.add(parent.id);
      a = parent;
    }
  }
  return { repo, parents, finished, archived: !!s?.archived };
}

/**
 * What the user opened and closed in the sessions sidebar: folded repository groups and expanded parents
 * (both kept across restarts), unfolded "finished" groups, the archived section and the filter. Every group
 * follows one rule: a click decides, a session selected from elsewhere reveals its groups once and never
 * locks them open.
 */
export function useSidebarState(
  selected: string | null,
  byId: ReadonlyMap<string, SessionSummary>,
  loaded = true,
) {
  const holding = useMemo(() => sessionGroups(selected, byId), [selected, byId]);
  const [query, setFilterQuery] = useState('');
  const q = query.trim().toLowerCase();
  const [filterFolds, setFilterFolds] = useState<GroupFolds>({});
  const [filterKids, setFilterKids] = useState<GroupFolds>({});
  useEffect(() => {
    if (!q) return;
    setFilterFolds((cur) => groupFoldsOnSelect(cur, holding.repo, selected));
    setFilterKids((cur) => groupFoldsOnSelect(cur, holding.parents, selected));
  }, [q, holding, selected]);

  /* repository groups (choice kept per repo across restarts; reveals are not stored) */
  const [repoFolds, setRepoFolds] = useState<GroupFolds>(() =>
    repoFoldsOf(readRepoFolds(), holding.repo, selected),
  );
  // On a cold start the last chat arrives with the session list. Treat it just like
  // a selection available at mount, then reveal subsequent navigation as usual.
  const restored = useRef(loaded);
  useEffect(() => {
    if (!loaded) return;
    if (!restored.current) {
      restored.current = true;
      setRepoFolds(repoFoldsOf(readRepoFolds(), holding.repo, selected));
      return;
    }
    setRepoFolds((cur) => groupFoldsOnSelect(cur, holding.repo, selected));
  }, [holding, selected, loaded]);
  const foldGroup = (id: string, folded: boolean) => {
    const update = (cur: GroupFolds) => groupFoldsOnToggle(cur, id, folded, holding.repo, selected);
    if (q) return setFilterFolds(update);
    setRepoFolds(update);
    writeRepoFolds({ ...readRepoFolds(), [id]: folded });
  };

  /* expanded parents (only explicit expansions are stored) */
  const [rawExpanded, setRawExpanded] = usePref(EXPANDED_KEY, '[]');
  const [kidFolds, setKidFolds] = useState<GroupFolds>(() =>
    Object.fromEntries([...parseExpanded(rawExpanded)].map((id) => [id, { open: true, revealedFor: null }])),
  );
  useEffect(() => {
    setKidFolds((cur) => groupFoldsOnSelect(cur, holding.parents, selected));
  }, [holding, selected]);
  const kidsOpen = (id: string) => (q ? groupOpen(filterKids, id, true) : groupOpen(kidFolds, id, false));
  const toggleKids = (id: string, open?: boolean) => {
    const shown = kidsOpen(id);
    const want = open ?? !shown;
    if (want === shown) return;
    const update = (cur: GroupFolds) => groupFoldsOnToggle(cur, id, shown, holding.parents, selected);
    if (q) return setFilterKids(update);
    setKidFolds(update);
    const next = parseExpanded(rawExpanded);
    if (want) next.add(id);
    else next.delete(id);
    setRawExpanded(JSON.stringify([...next]));
  };

  /* unfolded "finished" groups, per parent */
  const [finFolds, setFinFolds] = useState<GroupFolds>({});
  useEffect(() => {
    setFinFolds((cur) => groupFoldsOnSelect(cur, holding.finished, selected));
  }, [holding, selected]);
  const finOpen = (id: string) => groupOpen(finFolds, id, true);
  const toggleFinished = (id: string) =>
    setFinFolds((cur) => groupFoldsOnToggle(cur, id, groupOpen(cur, id, true), holding.finished, selected));

  const [archive, setArchive] = useState(false);
  const selectedArchive = holding.archived ? selected : null;
  useEffect(() => {
    if (selectedArchive) setArchive(true);
  }, [selectedArchive]);
  /** Archived items ticked for deletion; null when not selecting. */
  const [picked, setPicked] = useState<ReadonlySet<string> | null>(null);
  const togglePick = (id: string) =>
    setPicked((cur) => {
      const next = new Set(cur);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const setQuery = (text: string) => {
    if (text.trim().toLowerCase() !== q) {
      setFilterKids({});
      setFilterFolds({});
      setPicked(null);
    }
    setFilterQuery(text);
  };

  // Both approval shortcuts leave search. Reveal the entire unfiltered path, including
  // groups closed after this same chat was selected. Do not persist automatic reveals.
  const revealApproval = (id: string) => {
    const path = sessionGroups(id, byId);
    setQuery('');
    setRepoFolds((cur) => groupFoldsOnSelect(cur, path.repo, id, 'always'));
    setKidFolds((cur) => groupFoldsOnSelect(cur, path.parents, id, 'always'));
    setFinFolds((cur) => groupFoldsOnSelect(cur, path.finished, id, 'always'));
  };

  return {
    revealApproval,
    repoFolds: q ? filterFolds : repoFolds,
    foldGroup,
    /** Does this parent's row show its children? */
    kidsOpen,
    toggleKids,
    /** Does this parent's "finished" fold show its sessions? */
    finOpen,
    toggleFinished,
    archive,
    setArchive: (open: boolean) => {
      setPicked(null);
      setArchive(open);
    },
    picked,
    setPicked,
    togglePick,
    filter: { query, setQuery, close: () => setQuery('') },
    /** The active filter text, lower-cased; '' when the filter is closed or empty. */
    q,
  };
}

export type SidebarState = ReturnType<typeof useSidebarState>;

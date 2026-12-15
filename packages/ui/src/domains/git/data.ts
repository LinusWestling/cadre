import { useEffect, useRef } from 'react';
import { useRpc } from '../../api/hooks.ts';
import { useApp } from '../../state/app.tsx';

/**
 * Branches of one repository (`git.branches`); no id or `active: false` loads nothing. A repo switch never
 * shows the previous repo's list (useRpc drops answers for old params).
 */
export function useRepoBranches(repoId: string | undefined, active = true) {
  return useRpc('git.branches', active && repoId ? { repoId } : null);
}

/** Branches of the open repository. */
export function useBranches(active = true) {
  const { repo } = useApp();
  return useRepoBranches(repo?.id, active);
}

/** Commit activity for the 52-week bonsai; no id loads nothing. Asked again when `head` (the commit) changes. */
export function useCommitActivity(repoId: string | undefined, head: string) {
  const state = useRpc('git.activity', repoId ? { repoId, days: 364 } : null);
  const { reload } = state;
  const asked = useRef(head);
  useEffect(() => {
    if (asked.current === head) return;
    asked.current = head;
    reload();
  }, [head, reload]);
  return state;
}

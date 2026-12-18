import type { MethodParams } from '@aieditor/shared';
import { useEffect, useRef } from 'react';
import { useEvent, useRpc } from '../../api/hooks.ts';
import { useApp } from '../../state/app.tsx';
import { pollPullRequest } from './logic.ts';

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

/** Content-only edits emit fs.changed even when git status has the very same paths and counts. */
export function useTaskResult(repoId: string | undefined, base?: string | null) {
  const state = useRpc('git.task', repoId ? { repoId, base: base ?? undefined } : null);
  const { reload, loading } = state;
  useEvent('fs.changed', (event) => {
    if (event.repoId === repoId) reload();
  });
  useEvent('git.changed', (event) => {
    if (event.repoId === repoId) reload();
  });
  useEffect(() => {
    if (!repoId) return;
    window.addEventListener('focus', reload);
    return () => window.removeEventListener('focus', reload);
  }, [repoId, reload]);
  const running = state.data?.checks.state === 'running';
  useEffect(() => {
    if (!running || loading) return;
    const id = setTimeout(reload, 3000);
    return () => clearTimeout(id);
  }, [loading, running, reload]);
  return state;
}

/** Query GitHub only for an already published branch or after the user opens the PR action. */
export function usePullRequest(params: MethodParams<'git.pullRequest'> | null) {
  const state = useRpc('git.pullRequest', params);
  const { reload, loading, data } = state;
  useEffect(() => {
    if (!pollPullRequest(data, loading)) return;
    const id = setInterval(() => {
      if (document.visibilityState === 'visible') reload();
    }, 30_000);
    return () => clearInterval(id);
  }, [data, loading, reload]);
  return state;
}

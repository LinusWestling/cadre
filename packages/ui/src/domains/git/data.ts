import type { GitCommit, MethodParams } from '@aieditor/shared';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ApiError } from '../../api/client.ts';
import { useEvent, useRpc } from '../../api/hooks.ts';
import { useApp } from '../../state/app.tsx';
import { type Destination, importChecks } from './importDefinition.ts';
import { supportsDefinitions } from './languages.ts';
import { pollPullRequest } from './logic.ts';
import type { CommitPair } from './reviewDiffs.ts';
import { type ImportTarget, SYMBOL_LIMIT } from './symbols.ts';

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

export type ReviewRevision = MethodParams<'git.reviewSource'>['revision'];

function changesWithRepo(revision: ReviewRevision | undefined) {
  return !!revision && !(typeof revision === 'object' && 'commit' in revision);
}

export function useImportLookup(
  repoId: string,
  path: string,
  draft?: (path: string) => string | undefined,
  source?: ReviewRevision,
) {
  const { api, toast } = useApp();
  const read = useCallback(
    async (candidate: string) => {
      if (source)
        return (
          (await api.call('git.reviewSource', { repoId, path: candidate, revision: source })) ?? undefined
        );
      const text = draft?.(candidate);
      if (text !== undefined) return text;
      try {
        const file = await api.call('fs.read', { repoId, path: candidate });
        return file.binary || file.content.length > SYMBOL_LIMIT ? '' : file.content;
      } catch (error) {
        if (error instanceof ApiError && error.code === 'not_found') return;
        throw error;
      }
    },
    [api, repoId, draft, source],
  );
  const [revision, invalidate] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: invalidate cached colours when a dependency changes
  const checks = useMemo(
    () =>
      importChecks(
        path,
        async (file) => {
          if (source) return read(file);
          // Automatic checks only read small files eligible for Preview in this checkout.
          const text = draft?.(file);
          if (text !== undefined) return text;
          const entries = await api.call('preview.list', { repoId, target: file });
          const item = entries.find((e) => e.path === file);
          if (!item) return;
          return item.size > SYMBOL_LIMIT ? '' : read(file);
        },
        () => api.call('git.reviewTypePaths', { repoId, path, revision: source ?? 'worktree' }),
      ),
    [api, repoId, path, read, draft, revision, source],
  );
  useEvent('fs.changed', (e) => {
    if (!source && e.repoId === repoId && checks.touches(e.paths)) invalidate((r) => r + 1);
  });
  useEvent('git.changed', (e) => {
    if (e.repoId === repoId && changesWithRepo(source)) invalidate((r) => r + 1);
  });
  return useMemo(
    () => ({
      verify: checks.verify,
      subscribe: checks.subscribe,
      loading: checks.loading,
      async resolve(
        target: ImportTarget,
        live: () => boolean,
        open?: (to: Destination) => void | Promise<void>,
      ) {
        try {
          const found = await checks.resolve(target, read, live, !!open);
          if (!live()) return;
          if (open) {
            if (found) await open(found);
            else toast(`Couldn’t find ${target.member ?? target.name} in ${target.source}`, 'info');
          }
          return found;
        } catch {
          if (open && live()) toast(`Couldn’t open ${target.source}`, 'error');
        }
      },
    }),
    [checks, read, toast],
  );
}

// The selected patch is readable immediately. Load only sources the symbol resolver can use.
export function useDiffSource(path: string | undefined, revision?: ReviewRevision) {
  const { repo } = useApp();
  const file = repo && path && supportsDefinitions(path) ? { repoId: repo.id, path } : null;
  const disk = useRpc('fs.read', !revision ? file : null);
  const snapshot = useRpc('git.reviewSource', file && revision ? { ...file, revision } : null);
  useEvent('fs.changed', (e) => {
    if (!revision && file && e.repoId === file.repoId && e.paths.includes(file.path)) disk.reload();
  });
  useEvent('git.changed', (e) => {
    if (file && e.repoId === file.repoId && changesWithRepo(revision)) snapshot.reload();
  });
  if (revision) return { text: snapshot.data ?? undefined, loading: !!file && snapshot.loading };
  return {
    text: disk.data && !disk.data.binary ? disk.data.content : undefined,
    loading: !!file && disk.loading,
  };
}

/** Read names first, so a base comparison can be navigated before patch generation. */
export function useBaseDiffList(base: string | null, revision: string) {
  const { repo } = useApp();
  const query = useRpc('git.diffList', repo && base ? { repoId: repo.id, base } : null);
  const last = useRef(revision);
  const reload = query.reload;
  useEffect(() => {
    if (last.current !== revision && base) reload();
    last.current = revision;
  }, [base, revision, reload]);
  return query;
}

/** One log page at a time. Never append a late answer from another checkout or branch. */
export function useCommitPages(active: boolean, head: string | null, all: boolean) {
  const { repo } = useApp();
  const repoId = repo?.id;
  const key = JSON.stringify([repoId, head, all]);
  const [pages, setPages] = useState<{ key: string; prior: GitCommit[]; skip: number }>({
    key,
    prior: [],
    skip: 0,
  });
  if (key !== pages.key) setPages({ key, prior: [], skip: 0 });
  const limit = 100;
  const page = useRpc(
    'git.log',
    active && repoId && key === pages.key
      ? {
          repoId,
          limit,
          skip: pages.skip,
          ...(all ? { all: true } : head ? { ref: head } : {}),
        }
      : null,
  );
  const commits = useMemo(() => {
    const unique = new Map([...pages.prior, ...(page.data ?? [])].map((c) => [c.oid, c]));
    return [...unique.values()];
  }, [pages.prior, page.data]);
  const more = page.data?.length === limit;
  return {
    commits,
    loading: page.loading,
    error: page.error,
    retry: page.reload,
    more,
    next: () => {
      if (more && !page.loading) setPages({ key, prior: commits, skip: pages.skip + limit });
    },
  };
}

export function useCommitFiles(compare: CommitPair | null) {
  const { repo } = useApp();
  return useRpc('git.diffList', repo && compare ? { repoId: repo.id, compare } : null);
}

export function useIssueSource(repoId: string | undefined) {
  return useRpc('git.issueSource', repoId ? { repoId } : null);
}
export function useIssues(p: Omit<MethodParams<'git.listIssues'>, 'searchId'> | null) {
  const { api } = useApp();
  const searchId = useMemo(() => crypto.randomUUID(), []);
  const active = !!p;
  useEffect(() => {
    if (active)
      return () => {
        void api.call('git.cancelIssueSearch', { searchId }).catch(() => {});
      };
  }, [api, active, searchId]);
  return useRpc('git.listIssues', p && { ...p, searchId });
}

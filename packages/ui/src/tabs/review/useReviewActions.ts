import type { BranchHead, DiffHunk } from '@aieditor/shared';
import { useRef, useState, useSyncExternalStore } from 'react';
import { useAction } from '../../api/action.ts';
import { baseName } from '../../domains/git/logic.ts';
import { useApp } from '../../state/app.tsx';
import type { CommitProgress } from './CommitBar.tsx';
import type { DiscardTarget } from './DiscardModal.tsx';
import { pushToast } from './gitToast.tsx';
import { remoteOps, type useGit } from './useGit.ts';
import { sendReviewCmd } from './util.ts';

/** What "Discard hunk" names: its path, line counts and the function header git printed. */
export function hunkTarget(path: string, h: DiffHunk): DiscardTarget {
  return {
    kind: 'hunk',
    path,
    hunkId: h.id,
    added: h.lines.filter((l) => l.kind === 'add').length,
    removed: h.lines.filter((l) => l.kind === 'del').length,
    label: /^@@ [^@]+@@ ?(.*)$/.exec(h.header)?.[1] ?? '',
  };
}

/**
 * The review tab's git actions. `run` (useGit) shows every result; this adds the busy flag shared by
 * fetch / pull / push / commit, the bulk stage state, commit-then-push progress and discard with undo.
 * `onFilesChanged` is called when a file was written back outside git (undo).
 */
export function useReviewActions(
  run: ReturnType<typeof useGit>,
  head: BranchHead | undefined,
  onFilesChanged: () => void,
) {
  const { api, repo } = useApp();
  const repoId = repo?.id;
  const [bulk, setBulk] = useState<{ repoId: string; action: 'stage' | 'unstage' } | null>(null);
  const bulkAction = bulk?.repoId === repoId ? bulk?.action : undefined;
  const [commitProgress, setCommitProgress] = useState<CommitProgress | null>(null);
  const commitInFlight = useRef(false);
  const [act, acting] = useAction((fn: () => Promise<unknown>) => fn());
  const remote = useSyncExternalStore(remoteOps.subscribe, () => remoteOps.of(repoId));
  const busy = acting || !!remote;

  const stage = (paths: string[]) => run('git.stage', { paths });
  const unstage = (paths: string[]) => run('git.unstage', { paths });
  const stageAll = async (action: 'stage' | 'unstage') => {
    if (!repoId || bulkAction) return;
    const pending = { repoId, action };
    setBulk(pending);
    try {
      await run(action === 'stage' ? 'git.stage' : 'git.unstage');
    } finally {
      setBulk((current) => (current === pending ? null : current));
    }
  };

  const commit = async (message: string, push: boolean): Promise<boolean> => {
    if (busy || bulkAction || commitInFlight.current) return false;
    commitInFlight.current = true;
    setCommitProgress({ push, phase: 'commit' });
    try {
      const ok = await act(async () => {
        const r = await run(
          'git.commit',
          { message },
          {
            successActions: (res) => [
              ...(push
                ? []
                : [
                    {
                      label: `Push ${res.status?.branch.ahead || ''}`.trim(),
                      icon: 'up',
                      primary: true,
                      run: () => void run('git.push', { setUpstream: !res.status?.branch.upstream }),
                    },
                  ]),
              { label: 'View in history', run: () => sendReviewCmd('log') },
            ],
          },
        );
        if (!r?.ok) return false;
        if (push) {
          setCommitProgress({ push, phase: 'push' });
          await run('git.push', { setUpstream: !r.status?.branch.upstream });
        }
        return true;
      });
      return ok === true;
    } finally {
      commitInFlight.current = false;
      setCommitProgress(null);
    }
  };

  /**
   * Discard with undo: the file is read before git throws the change away, and the toast's Undo writes
   * it back. Text files only (binary or unreadable files can't be restored this way, so no Undo is offered).
   */
  const discard = async (t: DiscardTarget) => {
    if (t.kind === 'all') {
      await run('git.discard', {}, { toast: true });
      return;
    }
    const id = repoId as string;
    const snapshot = await api.call('fs.read', { repoId: id, path: t.path }).then(
      (f) => (f.binary ? null : f.content),
      () => null,
    );
    const params =
      t.kind === 'hunk' ? { hunks: [{ path: t.path, hunkIds: [t.hunkId] }] } : { paths: [t.path] };
    await run('git.discard', params, {
      toast: true,
      successActions: () =>
        snapshot === null
          ? []
          : [
              {
                label: 'Undo',
                icon: 'undo',
                primary: true,
                run: () =>
                  void api
                    .call('fs.write', { repoId: id, path: t.path, content: snapshot })
                    .then(() => {
                      onFilesChanged();
                      pushToast({ ok: true, title: `Restored ${baseName(t.path)}`, output: '' });
                    })
                    .catch((e: Error) =>
                      pushToast({ ok: false, title: 'Could not undo the discard', output: e.message }),
                    ),
              },
            ],
    });
  };

  // A second click before the toolbar shows the first one is not another request.
  const fromToolbar = (fn: () => Promise<unknown>) => {
    if (!remoteOps.of(repoId)) void act(fn);
  };

  return {
    busy,
    remote,
    bulkAction,
    commitProgress,
    stage,
    unstage,
    stageAll,
    fetch: () => fromToolbar(() => run('git.fetch')),
    pull: () => fromToolbar(() => run('git.pull')),
    push: () => fromToolbar(() => run('git.push', { setUpstream: !!head?.branch && !head.upstream })),
    commit,
    discard,
    /** Stage / unstage one hunk; discarding asks first through `askDiscard`. */
    hunkHandlers: (path: string, askDiscard: (t: DiscardTarget) => void) => ({
      onStage: (h: DiffHunk) => void run('git.stage', { hunks: [{ path, hunkIds: [h.id] }] }),
      onUnstage: (h: DiffHunk) => void run('git.unstage', { hunks: [{ path, hunkIds: [h.id] }] }),
      onDiscard: (h: DiffHunk) => askDiscard(hunkTarget(path, h)),
    }),
  };
}

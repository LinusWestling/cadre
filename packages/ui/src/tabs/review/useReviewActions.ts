import type { DiffHunk, GitStatus } from '@aieditor/shared';
import { useEffect, useMemo, useSyncExternalStore } from 'react';
import { useAction } from '../../api/action.ts';
import { ApiError } from '../../api/client.ts';
import { copyText } from '../../domains/CopyButton.tsx';
import { baseName } from '../../domains/git/logic.ts';
import { useApp } from '../../state/app.tsx';
import type { DiscardTarget } from './DiscardModal.tsx';
import { pushToast } from './gitToast.tsx';
import { latestStatus, projectedStatus, reviewWrites } from './reviewWrites.ts';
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

export function useReviewIndex(live: GitStatus | undefined) {
  const { repo } = useApp();
  const id = repo?.id ?? '';
  const state = useSyncExternalStore(reviewWrites.subscribe, () => reviewWrites.get(id));
  const confirmed = live && live.repoId === id ? latestStatus(live, state.confirmed) : undefined;
  useEffect(() => {
    if (live && state.confirmed) reviewWrites.observed(live);
  }, [live, state.confirmed]);
  const { stages, progress } = state;
  const status = useMemo(
    () => confirmed && projectedStatus(confirmed, { stages, progress }),
    [confirmed, stages, progress],
  );
  return { state, confirmed, status };
}

/** Run against the checkout captured at click time, even if the user switches repositories. */
export function useReviewActions(
  run: ReturnType<typeof useGit>,
  index: ReturnType<typeof useReviewIndex>,
  onFilesChanged: () => void,
) {
  const { api, repo } = useApp();
  const repoId = repo?.id;
  const { state, confirmed } = index;
  const head = confirmed?.branch;
  const bulkAction = state.stages.find((s) => !s.paths && !s.hunk)?.action;
  const commitProgress = state.progress;
  const [act, acting] = useAction((fn: () => Promise<unknown>) => fn());
  const remote = useSyncExternalStore(remoteOps.subscribe, () => remoteOps.of(repoId));
  const busy = acting || !!remote || !!commitProgress || state.stages.some((s) => s.hunk);
  const change = (
    action: 'stage' | 'unstage',
    paths?: string[],
    hunk?: { path: string; hunkIds: string[] },
  ) => {
    if (!repoId || paths?.length === 0) return Promise.resolve(undefined);
    return reviewWrites.stage(repoId, { action, paths, hunk: !!hunk }, () =>
      run(
        action === 'stage' ? 'git.stage' : 'git.unstage',
        hunk ? { hunks: [hunk] } : paths ? { paths } : {},
        { toast: !hunk },
      ),
    );
  };
  const stage = (paths: string[]) => change('stage', paths);
  const unstage = (paths: string[]) => change('unstage', paths);
  const stageAll = (action: 'stage' | 'unstage') => change(action);
  const commit = async (message: string, push: boolean): Promise<boolean> => {
    if (!confirmed || busy || remoteOps.of(repoId)) return false;
    return reviewWrites.commit(
      confirmed,
      () =>
        run(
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
        ),
      push ? (r) => run('git.push', { setUpstream: !r.status?.branch.upstream }) : undefined,
      () =>
        pushToast({
          ok: false,
          title: 'Commit canceled',
          output: 'Staging failed or the checkout changed. Review the staged files before committing.',
        }),
    );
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
    let snapshot: string | null = null;
    try {
      const file = await api.call('fs.read', { repoId: id, path: t.path });
      if (!file.binary && file.encoding === 'utf8') snapshot = file.content;
    } catch (error) {
      // Deleted paths and directories have no text snapshot. Other failures may be temporary.
      if (!(error instanceof ApiError && ['not_found', 'bad_request'].includes(error.code))) {
        pushToast({
          ok: false,
          title: 'Discard canceled',
          output: 'Could not read the file for Undo. Check the file and try again.',
        });
        return;
      }
    }
    const params =
      t.kind === 'hunk' ? { hunks: [{ path: t.path, hunkIds: [t.hunkId] }] } : { paths: [t.path] };
    await run('git.discard', params, {
      toast: true,
      successActions: ({ undoVersion }) =>
        snapshot === null || undoVersion === undefined
          ? []
          : [
              {
                label: 'Undo',
                icon: 'undo',
                primary: true,
                run: () =>
                  void api
                    .call('fs.write', {
                      repoId: id,
                      path: t.path,
                      content: snapshot,
                      expectedVersion: undoVersion,
                    })
                    .then(() => {
                      onFilesChanged();
                      pushToast({ ok: true, title: `Restored ${baseName(t.path)}`, output: '' });
                    })
                    .catch((e: Error) =>
                      pushToast({
                        ok: false,
                        title: 'Could not undo the discard',
                        output: e.message,
                        actions: [
                          {
                            label: 'Copy discarded version',
                            run: () =>
                              void copyText(snapshot).then(
                                (ok) => {
                                  if (ok) pushToast({ ok: true, title: 'Copied discarded version' });
                                },
                                (error: Error) =>
                                  pushToast({ ok: false, title: 'Could not copy', output: error.message }),
                              ),
                          },
                        ],
                      }),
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
    writing: state.stages.length > 0 || commitProgress?.phase === 'commit',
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
      onStage: (h: DiffHunk) => void change('stage', undefined, { path, hunkIds: [h.id] }),
      onUnstage: (h: DiffHunk) => void change('unstage', undefined, { path, hunkIds: [h.id] }),
      onDiscard: (h: DiffHunk) => askDiscard(hunkTarget(path, h)),
    }),
  };
}

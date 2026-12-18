import type { WorktreeInfo } from '@aieditor/shared';
import { useAction } from '../../api/action.ts';
import { isNotImplemented, useEvent, useRpc } from '../../api/hooks.ts';
import { useApp } from '../../state/app.tsx';
import { openInReview as requestReview } from '../../state/reviewLink.ts';
import { mergeBack } from './mergeBack.ts';

/** git's own wording is accurate but doesn't say what to do: translate the two common stops. */
function mergeStoppedMessage(wt: WorktreeInfo, raw: string): string {
  const base = wt.baseBranch ?? 'the base branch';
  if (/would be overwritten by merge/i.test(raw)) {
    const files = raw
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => /^\S+\.\w+$/.test(l) && !l.endsWith(':'));
    const list = files.length ? ` (${files.slice(0, 3).join(', ')}${files.length > 3 ? ', …' : ''})` : '';
    return `Not merged: ${base} has uncommitted changes to the same files${list}. Commit or stash them in Code review, then merge ${wt.branch} again.`;
  }
  if (/CONFLICT|Automatic merge failed/i.test(raw)) {
    return `Merge of ${wt.branch} into ${base} has conflicts: resolve them in Code review.`;
  }
  return `Merge stopped: ${raw}`;
}

/** Worktrees of the current repo (main checkout first), refreshed on git and session changes. */
export function useWorktrees(repoId: string | undefined) {
  const rpc = useRpc('worktree.list', repoId ? { repoId } : null);
  const reload = rpc.reload;
  useEvent('git.changed', () => reload());
  useEvent('session.created', () => reload());
  useEvent('repo.updated', () => reload());
  return {
    list: rpc.data ?? [],
    loading: rpc.loading,
    error: rpc.error && !isNotImplemented(rpc.error) ? rpc.error : undefined,
    reload,
  };
}

/**
 * cr-worktree compares a worktree against the branch it came from: ask Code review to show that
 * comparison (base = the tagged base branch) with the first file open.
 */
function compareWithBase(wt: WorktreeInfo | undefined) {
  if (!wt?.repoId || wt.isMain || !wt.branch || !wt.baseBranch) return;
  requestReview({ repoId: wt.repoId, branch: wt.branch, base: wt.baseBranch });
}

/**
 * Actions on a worktree: open it in Code review, merge it back, discard it. Errors are toasted. `stay`: a merge
 * that went through leaves the user where they are; one that stopped always opens Code review, to solve it.
 */
export function useWorktreeActions(all: WorktreeInfo[], reload?: () => void, { stay = false } = {}) {
  const { api, showCheckout, setTab, toast } = useApp();

  const [openInReview] = useAction(async (repoId: string | undefined) => {
    if (!repoId) return;
    const wt = all.find((w) => w.repoId === repoId);
    showCheckout(await api.call('repo.get', { repoId }), wt?.baseBranch ?? undefined);
    setTab('review');
    compareWithBase(wt);
  });

  const [merge, merging] = useAction(async (wt: WorktreeInfo, revision?: string) => {
    const r = await mergeBack(api, wt, all, revision);
    if (!(stay && r.merge.ok)) await openInReview(r.targetRepoId);
    toast(
      r.merge.ok
        ? `Merged ${wt.branch} into ${wt.baseBranch}${r.committed ? ' (committed its changes first)' : ''}`
        : mergeStoppedMessage(wt, r.merge.stderr.trim() || r.merge.stdout.trim() || r.merge.command),
      r.merge.ok ? 'info' : 'error',
    );
    reload?.();
  });

  const [discard, discarding] = useAction(async (wt: WorktreeInfo, mainRepoId: string) => {
    const r = await api.call('worktree.remove', {
      repoId: mainRepoId,
      path: wt.path,
      force: true,
      deleteBranch: true,
    });
    if (!r.ok) throw new Error(r.stderr || `${r.command} failed`);
    await openInReview(mainRepoId);
    toast(`Discarded ${wt.branch ?? 'worktree'}`);
    reload?.();
  });

  return { busy: merging || discarding, openInReview, merge, discard };
}

/** Short state for a worktree row: "1 changed", "2 ahead · ready to merge", "clean". */
export function worktreeState(w: WorktreeInfo): { dot: 'wait' | 'done' | 'idle'; text: string } {
  if (w.changed) return { dot: 'wait', text: `${w.changed} changed` };
  if (w.ahead) return { dot: 'done', text: 'ready to merge' };
  return { dot: 'idle', text: 'clean' };
}

/** Summary over the worktree and any commits since its base, used when the session has no edit totals. */
export function useWorktreeDiff(wt: WorktreeInfo | undefined) {
  const { api } = useApp();
  const repoId = wt?.repoId;
  const diff = useRpc(
    'git.diff',
    api.role === 'desktop' && repoId ? { repoId, base: wt.baseBranch ?? 'HEAD', contextLines: 0 } : null,
  );
  const { reload } = diff;
  useEvent('git.changed', (event) => {
    if (repoId && event.repoId === repoId) reload();
  });
  return diff;
}

import type { GitOpResult, WorktreeInfo } from '@aieditor/shared';
import type { ApiClient } from '../../api/client.ts';

export interface MergeBackResult {
  /** The checkout the branch was merged into (its repo id): open Code review there next. */
  targetRepoId: string;
  merge: GitOpResult;
  committed: boolean;
}

/**
 * Merge a child worktree back into the branch it came from, with W1's git methods only:
 * 1. commit whatever the child left uncommitted in its worktree (git.stage + git.commit),
 * 2. git.merge the worktree branch in the checkout that has the base branch checked out.
 * Conflicts stay in that checkout for W1's conflict view (cr-merge / cr-conflict).
 */
export async function mergeBack(
  api: ApiClient,
  wt: WorktreeInfo,
  all: WorktreeInfo[],
  revision?: string,
): Promise<MergeBackResult> {
  if (!wt.repoId || !wt.branch) throw new Error('This worktree has no branch to merge.');
  const base = wt.baseBranch;
  if (!base) throw new Error('Unknown base branch: merge it from Code review instead.');
  const target = all.find((w) => w.branch === base && w.path !== wt.path);
  if (!target?.repoId) {
    throw new Error(`${base} isn't checked out anywhere. Check it out, then merge ${wt.branch}.`);
  }
  let ref = wt.branch;
  if (revision) {
    const [task, into] = await Promise.all([
      api.call('git.task', { repoId: wt.repoId, base }),
      api.call('git.status', { repoId: target.repoId }),
    ]);
    if (
      task.revision !== revision ||
      task.branch !== wt.branch ||
      task.base !== base ||
      !task.head ||
      !task.files ||
      task.blocked ||
      task.checks.state === 'running' ||
      into.branch.branch !== base ||
      into.operation
    )
      throw new Error('The checkout changed. Review the merge again.');
    ref = task.head;
  }
  let committed = false;
  const status = await api.call('git.status', { repoId: wt.repoId });
  if (revision && (status.operation || status.branch.branch !== wt.branch || status.branch.oid !== ref))
    throw new Error('The worktree changed. Review the merge again.');
  if (!status.clean) {
    // Deletions and renames already in the index can no longer be added at their original paths.
    const paths = status.entries.filter((e) => e.worktree !== 'unmodified').map((e) => e.path);
    if (paths.length) {
      const staged = await api.call('git.stage', { repoId: wt.repoId, paths });
      if (!staged.ok) throw new Error(staged.stderr || `${staged.command} failed`);
    }
    const c = await api.call('git.commit', {
      repoId: wt.repoId,
      message: wt.sessionTitle ? `${wt.sessionTitle} (${wt.branch})` : `Work from ${wt.branch}`,
    });
    if (!c.ok) throw new Error(c.stderr || `${c.command} failed`);
    committed = true;
    if (revision) {
      const source = c.status ?? (await api.call('git.status', { repoId: wt.repoId }));
      if (!source.clean || !source.branch.oid || source.branch.branch !== wt.branch)
        throw new Error('Committed, but the worktree changed. Review it before merging.');
      ref = source.branch.oid;
    }
  }
  if (revision) {
    const into = await api.call('git.status', { repoId: target.repoId });
    if (into.operation || into.branch.branch !== base)
      throw new Error('The target checkout changed. Review it before merging.');
  }
  const merge = await api.call('git.merge', { repoId: target.repoId, ref });
  return { targetRepoId: target.repoId, merge, committed };
}

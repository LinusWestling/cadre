import {
  type GitOpResult,
  type SessionSummary,
  sessionNeedsCheckout,
  type WorktreeInfo,
} from '@aieditor/shared';
import type { ApiClient } from '../../api/client.ts';
import { samePath } from '../../state/checkout.ts';

export function checkoutBusy(
  path: string,
  chats: readonly Pick<SessionSummary, 'worktreePath' | 'state' | 'archived' | 'background' | 'lingering'>[],
) {
  return chats.some((s) => sessionNeedsCheckout(s) && samePath(path, s.worktreePath));
}

export interface MergeBackResult {
  /** The checkout the branch was merged into (its repo id): open Code review there next. */
  targetRepoId: string;
  merge: GitOpResult;
  committed: boolean;
}

/**
 * Merge only the reviewed commit into the checkout holding the base branch.
 * Conflicts stay in that checkout for Code review.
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
  const [task, into] = await Promise.all([
    api.call('git.task', { repoId: wt.repoId, base }),
    api.call('git.status', { repoId: target.repoId }),
  ]);
  if (
    (revision !== undefined &&
      (task.revision !== revision || task.base !== base || !task.files || task.checks.state === 'running')) ||
    task.branch !== wt.branch ||
    !task.head ||
    task.blocked ||
    into.branch.branch !== base ||
    into.operation
  )
    throw new Error('The checkout changed. Review the merge again.');

  let ref = task.head;
  if (task.dirty) {
    const c = await api.call('git.commit', {
      repoId: wt.repoId,
      message: wt.sessionTitle ? `${wt.sessionTitle} (${wt.branch})` : `Work from ${wt.branch}`,
      stageAllAtRevision: task.revision,
    });
    if (!c.ok) throw new Error(c.stderr || `${c.command} failed`);
    // Only the commit returned by this call was checked against the staged tree.
    if (!c.status?.clean || !c.status.branch.oid || c.status.branch.branch !== wt.branch)
      throw new Error('Committed, but the worktree changed. Review it before merging.');
    ref = c.status.branch.oid;
  }
  const merge = await api.call('git.merge', { repoId: target.repoId, ref, expectedBranch: base });
  return { targetRepoId: target.repoId, merge, committed: task.dirty };
}

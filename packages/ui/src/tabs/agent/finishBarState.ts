import {
  type GitDiffFile,
  INACTIVE_STATES,
  type PreviewItem,
  type SessionSummary,
  type WorktreeInfo,
} from '@aieditor/shared';
import { isWorking } from '../../domains/sessions/attention.ts';
import { filesChangedText } from '../../domains/sessions/list.ts';

export function canFinish(
  session: Pick<SessionSummary, 'archived' | 'origin' | 'state'>,
  pendingApproval: boolean,
  children: readonly SessionSummary[],
): boolean {
  return (
    !session.archived &&
    session.origin !== 'subagent' &&
    INACTIVE_STATES.includes(session.state) &&
    !pendingApproval &&
    !children.some(isWorking)
  );
}

export function changedWorktree(worktrees: readonly WorktreeInfo[], path: string, loading: boolean) {
  return loading
    ? undefined
    : worktrees.find(
        (wt) => wt.path === path && !wt.isMain && ((wt.changed ?? 0) > 0 || (wt.ahead ?? 0) > 0),
      );
}

export function finishBar(
  wt: WorktreeInfo | undefined,
  changes: SessionSummary['changes'],
  diff: readonly GitDiffFile[] | undefined,
  previews: readonly PreviewItem[],
  sessionId: string,
) {
  if (!wt) return null;
  // What a merge would bring. The session's own numbers add up every edit, also two to the same line.
  // An empty one counts too: the work was undone again.
  const totals = diff
    ? {
        files: diff.length,
        additions: diff.reduce((sum, file) => sum + file.additions, 0),
        deletions: diff.reduce((sum, file) => sum + file.deletions, 0),
      }
    : changes?.files
      ? changes
      : undefined;
  const preview = previews.reduce<PreviewItem | undefined>(
    (latest, item) =>
      item.sessionId === sessionId && item.repoId === wt.repoId && (!latest || item.mtimeMs > latest.mtimeMs)
        ? item
        : latest,
    undefined,
  );
  const base = wt.baseBranch ?? 'the base branch';
  const fallback = wt.changed
    ? `${wt.changed} file${wt.changed === 1 ? '' : 's'} changed`
    : `${wt.ahead} commit${wt.ahead === 1 ? '' : 's'} ahead`;
  return {
    title: totals
      ? filesChangedText(totals.files) + (totals.files ? ` +${totals.additions} −${totals.deletions}` : '')
      : fallback,
    context: `In a separate worktree, not yet in ${base}`,
    mergeLabel: wt.baseBranch ? `Merge into ${wt.baseBranch}` : undefined,
    preview,
  };
}

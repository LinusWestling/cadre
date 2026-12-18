import type { SessionSummary } from '@aieditor/shared';
import { useRpc } from '../../../api/hooks.ts';
import { Icon } from '../../../design/Icon.tsx';
import { useWorktreeActions, useWorktrees } from '../../../domains/git/worktrees.ts';
import { useApp } from '../../../state/app.tsx';

/** Mounted only while the user is inspecting an incoming report. */
export function ReportActions({ child }: { child: SessionSummary | undefined }) {
  const { repo, api } = useApp();
  const { list, reload } = useWorktrees(child ? (repo?.id ?? undefined) : undefined);
  const { merge, openInReview, busy } = useWorktreeActions(list, reload);
  const wt = child ? list.find((w) => w.path === child.worktreePath && !w.isMain) : undefined;
  const diff = useRpc('git.status', wt?.repoId ? { repoId: wt.repoId, peek: true } : null).data;
  if (!wt) return null;
  return (
    <div className="stack gap-2">
      <div className="row wrap">
        {diff && !diff.clean && (
          <span className="chip mono">
            {diff.entries.length} file{diff.entries.length === 1 ? '' : 's'} changed
          </span>
        )}
        <span className="chip">
          <Icon name="wt" size="s" />
          {wt.branch} · {wt.ahead || (diff && !diff.clean) ? 'not merged' : 'nothing to merge'}
        </span>
      </div>
      <div className="row wrap">
        {' '}
        <button
          type="button"
          className="btn pri"
          onClick={() => openInReview(wt.repoId)}
          data-testid="report-review"
        >
          Review its diff
        </button>
        <button
          type="button"
          className="btn"
          disabled={busy || api.role !== 'desktop'}
          onClick={() => merge(wt)}
        >
          <Icon name="merge" size="s" />
          Merge into {wt.baseBranch ?? 'its base'}
        </button>
      </div>
    </div>
  );
}

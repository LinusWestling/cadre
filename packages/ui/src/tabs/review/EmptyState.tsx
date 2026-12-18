import type { GitStatus } from '@aieditor/shared';
import { Icon } from '../../design/Icon.tsx';
import { Glyph } from '../../design/layout.tsx';
import { CommitBonsai } from '../../domains/git/CommitBonsai.tsx';
import { SetupActions } from '../../domains/onboarding/SetupActions.tsx';
import { useApp } from '../../state/app.tsx';
import { relTime } from './util.ts';

/** Nothing changed: say so and offer the next useful moves (cr-empty). */
export function EmptyState({
  status,
  onCompare,
  onHistory,
  onAgent,
}: {
  status: GitStatus;
  onCompare: () => void;
  onHistory: () => void;
  onAgent: () => void;
}) {
  const { repo, labelOf } = useApp();
  const b = status.branch;
  const sync = !b.upstream
    ? `${b.branch ?? 'HEAD'} has no upstream yet`
    : b.ahead === 0 && b.behind === 0
      ? `${b.branch} matches ${b.upstream}`
      : `${b.branch} is ${[b.ahead ? `${b.ahead} ahead` : '', b.behind ? `${b.behind} behind` : ''].filter(Boolean).join(', ')} of ${b.upstream}`;
  const fallback = <Glyph icon="check" />;
  return (
    <div className="empty t2 sm" data-testid="review-empty">
      {repo?.kind === 'repo' && b.oid ? (
        <CommitBonsai repoId={status.repoId} head={b.oid} name={labelOf(repo)} fallback={fallback} />
      ) : (
        fallback
      )}
      <div className="xl">No changes to review yet</div>
      <p>Changes will appear here when you or an agent edit this checkout.</p>
      {sync}
      {status.lastFetchAt
        ? ` · fetched ${relTime(status.lastFetchAt)} ago`.replace('just now ago', 'just now')
        : ' · not fetched yet'}
      <div className="row mt-2">
        <button type="button" className="btn" onClick={onCompare}>
          Compare with a branch
        </button>
        <button type="button" className="btn" onClick={onHistory}>
          <Icon name="history" size="s" />
          History
        </button>
        <button type="button" className="btn pri" onClick={onAgent}>
          Start an agent session
        </button>
      </div>
      <SetupActions />
    </div>
  );
}

import type { PermissionRequest, SessionSummary } from '@aieditor/shared';
import { useMemo } from 'react';
import { Dot } from '../../design/Dot.tsx';
import { useWorktreeActions, useWorktreeDiff, useWorktrees } from '../../domains/git/worktrees.ts';
import { usePreviewFiles } from '../../domains/preview/data.ts';
import { useSessions, useSpawnRequests } from '../../domains/sessions/data.ts';
import { below, buildTree } from '../../domains/sessions/list.ts';
import { useApp } from '../../state/app.tsx';
import { requestPreview } from '../../state/previewLink.ts';
import { openInReview } from '../../state/reviewLink.ts';
import { canFinish, changedWorktree, finishBar } from './finishBarState.ts';

/** Chat uses the same result for the bar and for suppressing the duplicate file counts. */
export function useFinishBar(
  session: SessionSummary,
  perms: readonly PermissionRequest[],
  files: { n: number; a: number; d: number; paths: string[] },
  review: (paths: string[]) => void,
) {
  const { api, conn, setTab } = useApp();
  const { list: sessions } = useSessions();
  const children = useMemo(() => below(buildTree(sessions), session.id), [sessions, session.id]);
  const spawns = useSpawnRequests();
  const belongsToChat = (id: string) => id === session.id || children.some((child) => child.id === id);
  const pending =
    perms.some((p) => belongsToChat(p.sessionId)) ||
    spawns.some((p) => p.state !== 'queued' && belongsToChat(p.parentSessionId));
  const eligible = canFinish(session, pending, children);
  const { list, loading, reload } = useWorktrees(eligible ? session.repoId : undefined);
  const wt = changedWorktree(list, session.worktreePath, loading || conn !== 'open');
  const changes = files.n ? { files: files.n, additions: files.a, deletions: files.d } : session.changes;
  const desktop = api.role === 'desktop';
  const diff = useWorktreeDiff(changes?.files ? undefined : wt);
  const previews = usePreviewFiles(desktop ? wt?.repoId : undefined);
  const { busy, merge } = useWorktreeActions(list, reload);
  const bar = finishBar(wt, changes, diff.data, previews.data ?? [], session.id);
  if (!wt || !bar || (desktop && wt.repoId && !changes?.files && diff.loading)) return null;

  const previewPath = bar.preview?.path;
  return {
    ...bar,
    busy,
    onMerge: desktop && bar.mergeLabel && wt.branch && wt.repoId ? () => void merge(wt) : undefined,
    onPreview: previewPath
      ? () => {
          requestPreview(encodeURI(`${wt.path}/${previewPath}`));
          setTab('preview');
        }
      : undefined,
    onReview: () => {
      // Committed work is not among the uncommitted changes: compare with the base branch instead.
      if ((wt.ahead ?? 0) > 0 && wt.repoId && wt.branch && wt.baseBranch) {
        openInReview({ repoId: wt.repoId, branch: wt.branch, base: wt.baseBranch });
        setTab('review');
      } else {
        review(files.paths.length ? files.paths : (diff.data?.map((file) => file.path) ?? []));
      }
    },
  };
}

export function FinishBar({ bar }: { bar: NonNullable<ReturnType<typeof useFinishBar>> }) {
  return (
    <div className="ag-finish" data-testid="finish-bar">
      <div>
        <div className="ag-finish-title">
          <Dot tone="ok" />
          {bar.title}
        </div>
        <div className="ag-finish-context">{bar.context}</div>
      </div>
      <div className="ag-finish-actions">
        {bar.onPreview && (
          <button type="button" className="btn" onClick={bar.onPreview}>
            Open preview
          </button>
        )}
        {bar.onMerge && (
          <button
            type="button"
            className="btn"
            onClick={bar.onMerge}
            disabled={bar.busy}
            title="Commits any uncommitted changes before merging"
          >
            {bar.mergeLabel}
          </button>
        )}
        <button type="button" className="btn pri" onClick={bar.onReview}>
          Review changes
        </button>
      </div>
    </div>
  );
}

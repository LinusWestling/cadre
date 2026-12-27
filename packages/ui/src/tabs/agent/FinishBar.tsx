import {
  type ChatItem,
  type GitTaskResult,
  PROVIDERS,
  type SessionSummary,
  type WorktreeInfo,
} from '@aieditor/shared';
import { useEffect, useMemo, useState } from 'react';
import { useAction } from '../../api/action.ts';
import { Dot } from '../../design/Dot.tsx';
import { ConfirmModal } from '../../design/Modal.tsx';
import { RollingNumber } from '../../design/RollingNumber.tsx';
import { useTaskResult } from '../../domains/git/data.ts';
import { useWorktreeActions, useWorktrees } from '../../domains/git/worktrees.ts';
import { usePreviewFiles } from '../../domains/preview/data.ts';
import { usePermissions, useSpawnRequests } from '../../domains/sessions/data.ts';
import { below, buildTree, filesChangedText } from '../../domains/sessions/list.ts';
import { useNewSessionDefaults } from '../../domains/sessions/newSession.ts';
import { useApp } from '../../state/app.tsx';
import { requestPreview } from '../../state/previewLink.ts';
import { openInReview, selectSession } from '../../state/reviewLink.ts';
import {
  canFinish,
  checkRun,
  mergeTarget,
  newestOutput,
  resultStatus,
  reviewPrompt,
  reviewTarget,
  taskCheckout,
  turnOutcome,
} from './finishBarState.ts';
import { TaskChecks, TaskPullRequest } from './TaskActions.tsx';
import './finishEvidence.css';

/** Share the branch lookup with the chat header. A session's repoId can be its parent checkout. */
export function useFinishBar(
  session: SessionSummary,
  sessions: SessionSummary[],
  items: ChatItem[],
  ready: boolean,
) {
  const { api, conn, repo } = useApp();
  const trees = useWorktrees(repo?.kind === 'folder' ? undefined : session.repoId);
  const children = useMemo(() => below(buildTree(sessions), session.id), [sessions, session.id]);
  const perms = usePermissions();
  const spawns = useSpawnRequests();
  const belongs = (id: string) => id === session.id || children.some((child) => child.id === id);
  const pending = perms.some((p) => belongs(p.sessionId)) || spawns.some((p) => belongs(p.parentSessionId));
  const eligible =
    ready &&
    api.role === 'desktop' &&
    conn === 'open' &&
    repo?.kind === 'repo' &&
    canFinish(session, pending, children) &&
    !items.some((item) => item.kind === 'user' && item.delivery === 'queued');
  const wt = eligible ? taskCheckout(trees.list, session.worktreePath) : undefined;
  const task = useTaskResult(wt?.repoId, wt?.baseBranch);
  const previews = usePreviewFiles(wt?.repoId);
  const outcome = eligible ? turnOutcome(session, items) : null;
  const show = items.length > 0 || outcome !== 'Finished';
  return {
    worktrees: trees.list,
    finish: show && outcome ? { session, trees, wt, task, outcome, previews: previews.data ?? [] } : null,
  };
}

type Bar = NonNullable<ReturnType<typeof useFinishBar>['finish']>;

export function FinishBar({ bar, firstResult }: { bar: Bar; firstResult?: string | null | false }) {
  const { trees, wt, task, session, outcome, previews } = bar;
  const { setTab } = useApp();
  const result = task.data;
  const revision = result?.revision;
  const checkState = result?.checks.state;
  const [run, setRun] = useState<{ session: string; revision: string } | null>(null);
  useEffect(() => {
    setRun((previous) => {
      if (!revision || !checkState) return null;
      const nextRun = checkRun(
        previous?.session === session.id ? previous.revision : null,
        revision,
        checkState,
      );
      return nextRun ? { session: session.id, revision: nextRun } : null;
    });
  }, [session.id, revision, checkState]);
  const status = resultStatus(outcome, result, task.loading);
  const error =
    trees.error?.message ??
    task.error?.message ??
    (!trees.loading && !wt?.repoId ? 'This checkout is no longer available.' : null);
  const preview = wt?.repoId ? newestOutput(previews, wt.repoId, session.id) : undefined;
  const first = outcome === 'Finished' && firstResult;
  return (
    <div className="ag-finish" data-testid="finish-bar">
      <div className="min0" role="status">
        <div className="ag-finish-title">
          <Dot tone={status.tone} />
          {status.label}
          {result && (
            <span
              className={
                run?.session === session.id &&
                run.revision === result.revision &&
                result.checks.state === 'passed'
                  ? 'finish-evidence reveal'
                  : 'finish-evidence'
              }
              onAnimationEnd={(event) => {
                if (event.target === event.currentTarget) setRun(null);
              }}
            >
              <RollingNumber value={filesChangedText(result.files)} />
              {result.files > 0 && (
                <span className="ag-finish-lines">
                  <RollingNumber value={`+${result.additions}`} className="add-t" />{' '}
                  <RollingNumber value={`−${result.deletions}`} className="del-t" />
                  {result.partial && (
                    <span className="t2" title="Some untracked files exceeded the size or count limit">
                      {' '}
                      · Partial line counts
                    </span>
                  )}
                </span>
              )}
            </span>
          )}
        </div>
        {first && (
          <div className="ag-finish-context" data-testid="first-task-result">
            {first}
          </div>
        )}
        <div className="ag-finish-context">
          {error ??
            (result && wt ? (
              <>
                {wt.isMain ? 'Main checkout' : 'Worktree'} · {result.branch ?? 'Detached HEAD'}
                {result.base
                  ? ` vs ${result.base}`
                  : result.head
                    ? result.dirty
                      ? ' · Uncommitted changes'
                      : ' · Clean'
                    : ' · No commits yet'}
                {result.blocked && ` · ${result.blocked}`}
              </>
            ) : (
              'Reading changes…'
            ))}
        </div>
      </div>
      <div className="ag-finish-actions">
        {error && (
          <button
            type="button"
            className="btn sm"
            onClick={() => {
              trees.reload();
              task.reload();
            }}
          >
            Retry
          </button>
        )}
        {preview && wt && (
          <button
            type="button"
            className="btn sm"
            title={preview.path}
            onClick={(e) => {
              requestPreview(
                encodeURI(`${wt.path}/${preview.path}`),
                e.detail ? e.currentTarget.getBoundingClientRect() : null,
              );
              setTab('preview');
            }}
          >
            Open preview
          </button>
        )}
        {result && wt?.repoId && !error && (
          <TaskActions key={session.id} bar={bar} task={result} wt={wt} repoId={wt.repoId} />
        )}
      </div>
    </div>
  );
}

function TaskActions({
  bar,
  task,
  wt,
  repoId,
}: {
  bar: Bar;
  task: GitTaskResult;
  wt: WorktreeInfo;
  repoId: string;
}) {
  const { api, setTab } = useApp();
  const { trees, session, outcome } = bar;
  const { busy, merge } = useWorktreeActions(
    trees.list,
    () => {
      trees.reload();
      bar.task.reload();
    },
    { stay: true },
  );
  const [confirm, setConfirm] = useState<string | null>(null);
  const target = mergeTarget(wt, task, trees.list);
  const review = () => {
    openInReview(reviewTarget(repoId, task));
    setTab('review');
  };
  const pick = useNewSessionDefaults();
  const [start, starting] = useAction(async () => {
    if (!pick.info || !pick.status.ok) throw new Error('Connect an agent first.');
    const next = await api.call('session.create', {
      repoId: session.repoId,
      worktree: { path: wt.path },
      provider: pick.provider,
      backend: pick.info.backend,
      model: pick.model,
      effort: pick.effort,
      mode: pick.info.modes.some((m) => m.mode === 'plan' && m.native) ? 'plan' : 'ask',
      title: `Review ${session.title}`.slice(0, 200),
      prompt: reviewPrompt(task),
    });
    selectSession(next.id);
  });
  const disabled = busy || bar.task.loading;
  const changed = task.files > 0 || task.dirty;
  const finished = outcome === 'Finished';
  return (
    <>
      <TaskChecks repoId={repoId} path={wt.path} task={task} disabled={disabled} reload={bar.task.reload} />
      {changed && (
        <button
          type="button"
          className="btn sm"
          disabled={disabled || starting || !pick.status.ok}
          aria-busy={starting}
          title={
            pick.status.ok
              ? 'Start an independent review in a new chat in this checkout'
              : 'Connect an agent first'
          }
          onClick={() => void start()}
        >
          {starting ? 'Starting review…' : `Ask ${PROVIDERS[pick.provider].label} to review`}
        </button>
      )}
      {finished && target && (
        <button
          type="button"
          className="btn sm"
          disabled={disabled}
          aria-busy={busy}
          onClick={() => setConfirm(task.revision)}
        >
          {busy ? 'Merging' : 'Merge'} into <span className="ell">{target.branch}</span>…
        </button>
      )}
      {target && confirm === task.revision && finished && (
        <ConfirmModal
          title={`Merge into ${target.branch}?`}
          glyph="merge"
          confirmLabel={task.dirty ? 'Commit and merge' : 'Merge'}
          busy={busy}
          onCancel={() => setConfirm(null)}
          onConfirm={() => {
            setConfirm(null);
            void merge(wt, task.revision);
          }}
          body={
            <>
              This will{' '}
              {task.dirty && (
                <>
                  commit <b>all uncommitted changes</b> in {wt.path} and{' '}
                </>
              )}
              merge {task.branch} into {target.branch} in {target.path}.{' '}
              {task.checks.state !== 'passed' && 'These changes have not passed local checks.'}
            </>
          }
        />
      )}
      {finished && task.github && task.branch && task.prBase && (
        <TaskPullRequest
          key={`${task.github}/${task.branch}`}
          repoId={repoId}
          task={task}
          title={session.title}
          disabled={disabled}
          onReview={review}
        />
      )}
      {changed && (
        <button type="button" className="btn sm pri" disabled={busy} onClick={review}>
          Review changes
        </button>
      )}
    </>
  );
}

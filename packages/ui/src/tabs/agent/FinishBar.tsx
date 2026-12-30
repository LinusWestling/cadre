import {
  type ChatItem,
  type GitTaskResult,
  PROVIDERS,
  type SessionSummary,
  type WorktreeInfo,
} from '@aieditor/shared';
import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { useAction } from '../../api/action.ts';
import { Icon } from '../../design/Icon.tsx';
import { ConfirmModal } from '../../design/Modal.tsx';
import { Menu, type MenuItem } from '../../design/Popover.tsx';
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
import { useTaskChecks, useTaskPullRequest } from './TaskActions.tsx';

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
  const status = outcome && resultStatus(outcome, task.data, task.loading);
  const showChecks =
    !!status &&
    !!wt?.repoId &&
    !trees.error &&
    !task.error &&
    (status.label === 'Verified' || status.label === 'Checking…' || status.label === 'Checks failed');
  return {
    worktrees: trees.list,
    finish:
      show && outcome && status
        ? { status, showChecks, session, trees, wt, task, outcome, previews: previews.data ?? [] }
        : null,
  };
}

type Bar = NonNullable<ReturnType<typeof useFinishBar>['finish']>;

export function ChangesButton({
  files,
  additions,
  deletions,
  partial,
  onReview,
  title,
  disabled,
}: {
  files: number;
  additions: number;
  deletions: number;
  partial?: boolean | undefined;
  onReview: () => void;
  title?: string | undefined;
  disabled?: boolean;
}) {
  const count = filesChangedText(files);
  return (
    <button
      type="button"
      className="ag-review"
      aria-label={`Review changes · ${count}`}
      title={[title, count, partial && 'Partial line counts'].filter(Boolean).join(' · ')}
      onClick={onReview}
      disabled={disabled}
    >
      <Icon name="layers" size="s" />
      <span className="ag-review-label">Review</span>
      <span>
        <RollingNumber value={files} />
        <span className="ag-review-unit">{files === 1 ? ' file' : ' files'}</span>
      </span>
      <span className="ag-review-lines">
        <RollingNumber value={`+${additions}`} className="add-t" />
        <RollingNumber value={`−${deletions}`} className="del-t" />
        {partial && '…'}
      </span>
    </button>
  );
}

export function FinishBar({
  bar,
  firstResult,
  showChecks,
}: {
  bar: Bar;
  showChecks: boolean;
  firstResult?: string | null | false;
}) {
  const { trees, wt, task, session, previews } = bar;
  const { setTab } = useApp();
  const error =
    trees.error?.message ??
    task.error?.message ??
    (!trees.loading && !wt?.repoId ? 'This checkout is no longer available.' : null);
  const preview = wt?.repoId ? newestOutput(previews, wt.repoId, session.id) : undefined;
  const openFile =
    preview && wt
      ? () => {
          requestPreview(encodeURI(`${wt.path}/${preview.path}`));
          setTab('preview');
        }
      : undefined;
  if (error)
    return (
      <button
        type="button"
        className="ag-retry"
        title={error}
        onClick={() => {
          trees.reload();
          task.reload();
        }}
      >
        Retry changes
      </button>
    );
  if (!task.data || !wt?.repoId) return null;
  return (
    <TaskActions
      key={`${session.id}/${task.data.github}/${task.data.branch}`}
      showChecks={showChecks}
      bar={bar}
      task={task.data}
      wt={wt}
      repoId={wt.repoId}
      firstResult={firstResult || undefined}
      openFile={openFile}
    />
  );
}

function TaskActions({
  showChecks,
  bar,
  openFile,
  firstResult,
  task,
  wt,
  repoId,
}: {
  bar: Bar;
  showChecks: boolean;
  firstResult: string | undefined;
  openFile: (() => void) | undefined;
  task: GitTaskResult;
  wt: WorktreeInfo;
  repoId: string;
}) {
  const { api, setTab } = useApp();
  const { trees, session, outcome, status } = bar;
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [run, setRun] = useState<string | null>(null);
  useEffect(() => {
    setRun((previous) => checkRun(previous, task.revision, task.checks.state));
  }, [task.revision, task.checks.state]);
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
  const checks = useTaskChecks({ repoId, path: wt.path, task, disabled, reload: bar.task.reload });
  const pr = useTaskPullRequest({
    repoId,
    task,
    enabled: finished && changed,
    title: session.title,
    disabled,
    onReview: review,
  });
  const items: MenuItem[] = [{ label: checks.label, icon: 'check', run: checks.open }];
  if (changed)
    items.push({
      label: starting ? 'Starting review…' : `Ask ${PROVIDERS[pick.provider].label} to review`,
      icon: 'agent',
      disabled: disabled || starting || !pick.status.ok,
      run: () => void start(),
    });
  if (finished && task.github && task.branch && task.prBase)
    items.push({ label: pr.label, icon: 'branch', disabled, run: pr.open });
  if (finished && target)
    items.push({
      label: `Merge into ${target.branch}…`,
      icon: 'merge',
      disabled,
      run: () => setConfirm(task.revision),
    });
  if (openFile) items.push({ label: 'Open latest file', icon: 'file', run: openFile });

  const context = [firstResult, task.branch, task.base && `vs ${task.base}`, task.blocked]
    .filter(Boolean)
    .join(' · ');
  return (
    <>
      {showChecks && (
        <button
          type="button"
          className="ag-check-status"
          data-tone={status.tone}
          onClick={checks.open}
          aria-label={status.label}
          title={checks.label}
        >
          {status.tone === 'ok' ? (
            <svg
              aria-hidden="true"
              className={run === task.revision ? 'check-ring finish' : 'check-ring'}
              viewBox="0 0 24 24"
              onAnimationEnd={(e) => {
                if (e.target === e.currentTarget) setRun(null);
              }}
            >
              <circle cx="12" cy="12" r="9" pathLength={1} />
              <path d="M8 12l3 3 5-6" pathLength={1} />
            </svg>
          ) : (
            <Icon name={status.tone === 'err' ? 'warn' : 'clock'} size="s" />
          )}
          <span className="ell">{status.label}</span>
        </button>
      )}
      {changed ? (
        <div className="ag-finish" data-testid="finish-bar">
          <ChangesButton
            files={task.files}
            additions={task.additions}
            deletions={task.deletions}
            partial={task.partial}
            onReview={review}
            title={context}
            disabled={busy}
          />
          <button
            type="button"
            className="ag-more"
            aria-label="Change actions"
            title="Checks, review and pull request"
            aria-haspopup="menu"
            aria-expanded={!!anchor}
            onClick={(e) => setAnchor(anchor ? null : e.currentTarget)}
          >
            <Icon name="cd" size="s" />
          </button>
          {anchor && <Menu items={items} anchor={anchor} width={244} onClose={() => setAnchor(null)} />}
        </div>
      ) : (
        openFile && (
          <button type="button" className="ag-review" onClick={openFile}>
            <Icon name="file" size="s" /> Open file
          </button>
        )
      )}
      {(checks.dialog || pr.dialog || confirm) &&
        createPortal(
          <>
            {checks.dialog}
            {pr.dialog}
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
          </>,
          document.querySelector('.win.app') ?? document.body,
        )}
    </>
  );
}

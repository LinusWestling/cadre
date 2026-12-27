import type { GitPullRequest, GitTaskResult } from '@aieditor/shared';
import { useEffect, useState } from 'react';
import { useAction } from '../../api/action.ts';
import { ChoiceRow } from '../../design/controls.tsx';
import { Modal } from '../../design/Modal.tsx';
import { usePullRequest } from '../../domains/git/data.ts';
import { useApp } from '../../state/app.tsx';
import { checkRun, ciLabel } from './finishBarState.ts';

interface ActionProps {
  repoId: string;
  task: GitTaskResult;
  disabled: boolean;
}

export function TaskChecks({
  repoId,
  path,
  task,
  disabled,
  reload,
}: ActionProps & {
  path: string;
  reload: () => void;
}) {
  const { api } = useApp();
  const [dialog, setDialog] = useState<{ revision: string; auto: boolean } | null>(null);
  const { checks, revision } = task;
  const [lastRun, setRun] = useState<string | null>(null);
  useEffect(() => {
    setRun((previous) => checkRun(previous, revision, checks.state));
  }, [checks.state, revision]);
  const running = checks.state === 'running';
  const [change, busy] = useAction(async (action: 'once' | 'enable' | 'disable' | 'cancel') => {
    try {
      await api.call(
        'git.taskChecks',
        action === 'once' || action === 'enable'
          ? { repoId, action, revision, trust: true }
          : { repoId, action },
      );
      if (action !== 'cancel') setDialog(null);
    } finally {
      reload();
    }
  });
  const label = {
    unrun: checks.scripts.length ? 'Run checks…' : 'No checks configured',
    running: 'Show checks',
    passed: 'Checks passed',
    failed: 'View failure',
    cancelled: 'Checks cancelled',
    stale: 'Changes since checks',
  }[checks.state];
  const close = () => {
    if (!busy) setDialog(null);
  };
  return (
    <>
      <button type="button" className="btn sm" onClick={() => setDialog({ revision, auto: false })}>
        {checks.state === 'passed' && (
          <svg
            aria-hidden="true"
            className={lastRun === revision ? 'check-ring finish' : 'check-ring'}
            viewBox="0 0 24 24"
            onAnimationEnd={(e) => {
              if (e.target === e.currentTarget) setRun(null);
            }}
          >
            <circle cx="12" cy="12" r="9" pathLength={1} />
            <path d="M8 12l3 3 5-6" pathLength={1} />
          </svg>
        )}
        {label}
        {checks.automatic && ' · Auto'}
      </button>
      {dialog && (
        <Modal
          title="Project checks"
          onClose={close}
          size="l"
          testId="task-checks"
          footer={
            <>
              <button type="button" className="btn" disabled={busy} onClick={close}>
                Close
              </button>
              {checks.automatic && (
                <button type="button" className="btn" disabled={busy} onClick={() => void change('disable')}>
                  Turn off automatic checks
                </button>
              )}
              {running ? (
                <button type="button" className="btn" disabled={busy} onClick={() => void change('cancel')}>
                  Stop checks
                </button>
              ) : (
                checks.scripts.length > 0 && (
                  <button
                    type="button"
                    className="btn pri"
                    disabled={busy || disabled || !!task.blocked || dialog.revision !== revision}
                    onClick={() => void change(dialog.auto ? 'enable' : 'once')}
                  >
                    {dialog.auto ? 'Trust and enable' : 'Run checks now'}
                  </button>
                )
              )}
            </>
          }
        >
          <div className="stack gap-3 sm ag-result-detail">
            <div className="t2">{path}</div>
            {checks.scripts.length ? (
              <>
                <div>
                  Only run checks in a project you trust. These npm scripts execute project code with your
                  account’s access.
                </div>
                <div className="ag-result-log mono scroll">
                  {checks.scripts.map(({ name, script }) => (
                    <div key={name}>
                      <b>npm --ignore-scripts run {name}</b>
                      <div className="t2 pre-wrap">{script}</div>
                    </div>
                  ))}
                </div>
                {!checks.automatic && !running && (
                  <ChoiceRow
                    multi
                    label="Run automatically after agent turns in this checkout"
                    description="Until the app restarts or package.json or .npmrc changes. Future edits may change the code these scripts run."
                    on={dialog.auto}
                    onClick={() => setDialog({ ...dialog, auto: !dialog.auto })}
                  />
                )}
              </>
            ) : (
              <div>
                Add typecheck, lint, test or check:boundaries scripts to package.json in this checkout to
                enable project checks.
              </div>
            )}
            {task.blocked && <div>{task.blocked}</div>}
            {checks.state === 'stale' && (
              <div>These results are for an earlier version of this checkout.</div>
            )}
            {!running && dialog.revision !== revision && (
              <div>The checkout changed. Reopen this dialog to review the current scripts.</div>
            )}
            {checks.output && <pre className="ag-result-log scroll pre-wrap m0">{checks.output}</pre>}
          </div>
        </Modal>
      )}
    </>
  );
}

export function TaskPullRequest({
  repoId,
  task,
  title,
  disabled,
  onReview,
}: ActionProps & {
  title: string;
  onReview: () => void;
}) {
  const { api, toast } = useApp();
  const [dialog, setDialog] = useState<string | null>(null);
  const [subject, setSubject] = useState(title.slice(0, 256));
  const [body, setBody] = useState('');
  const [created, setCreated] = useState<GitPullRequest | null>();
  const { github, branch, prBase: base, revision } = task;
  const query = usePullRequest(
    github && branch && (dialog || task.published || created !== undefined)
      ? { repoId, github, branch }
      : null,
  );
  const pr = query.data ?? created;
  useEffect(() => {
    // Stop using the creation receipt once the normal CI query has seen the PR (it can later close).
    if (query.data) setCreated(null);
  }, [query.data]);
  const [publish, busy] = useAction(async () => {
    if (!github || !branch || !base || dialog !== revision) return;
    try {
      const result = await api.call('git.createPullRequest', {
        repoId,
        github,
        branch,
        base,
        title: subject,
        body,
        revision,
        confirm: true,
      });
      setCreated(result);
      toast(`Created pull request #${result.number}`);
      setDialog(null);
    } finally {
      query.reload();
    }
  });
  const close = () => {
    if (!busy) setDialog(null);
  };
  const problem =
    task.blocked ||
    (task.dirty
      ? 'Commit or stash all changes in Code review before publishing.'
      : task.checks.state === 'running'
        ? 'Wait for checks to finish.'
        : !task.head || !task.files
          ? 'There are no changes to publish.'
          : dialog !== revision
            ? 'The checkout changed. Reopen this dialog to review the latest commit.'
            : null);
  const link = pr && (
    <a
      className="btn sm"
      href={pr.url}
      target="_blank"
      rel="noopener noreferrer"
      title={`Open pull request into ${pr.base}`}
    >
      #{pr.number} · {ciLabel(pr, task)}
    </a>
  );
  return (
    <>
      {link ?? (
        <button
          type="button"
          className="btn sm"
          disabled={disabled || busy}
          onClick={() => setDialog(revision)}
        >
          Pull request…
        </button>
      )}
      {dialog && (
        <Modal
          title={pr ? 'Open pull request' : 'Create pull request'}
          size="l"
          onClose={close}
          testId="task-pr"
          footer={
            <>
              <button type="button" className="btn" disabled={busy} onClick={close}>
                {pr ? 'Close' : 'Cancel'}
              </button>
              {pr ? (
                link
              ) : query.error ? (
                <button type="button" className="btn" onClick={query.reload}>
                  Retry
                </button>
              ) : task.dirty || task.blocked ? (
                <button type="button" className="btn" onClick={onReview}>
                  Open Code review
                </button>
              ) : (
                <button
                  type="button"
                  className="btn pri"
                  disabled={busy || disabled || query.loading || !!problem || !subject.trim()}
                  onClick={() => void publish()}
                >
                  {busy ? 'Publishing…' : 'Push and create PR'}
                </button>
              )}
            </>
          }
        >
          <div className="stack gap-3 sm ag-result-detail">
            <b>
              {github} · {branch} → {pr?.base ?? base}
            </b>
            {query.error ? (
              <div role="alert">{query.error.message}</div>
            ) : query.loading && !pr ? (
              <div>Looking for an open pull request…</div>
            ) : pr ? (
              <div>This branch already has an open pull request.</div>
            ) : problem ? (
              <div>{problem}</div>
            ) : (
              <>
                <div>
                  Push {branch} at <code>{task.head?.slice(0, 10)}</code> to origin and create a pull request
                  on GitHub with your gh account.{' '}
                  {task.checks.state !== 'passed' && 'These changes have not passed local checks.'}
                </div>
                <label className="stack gap-1">
                  Title
                  <input
                    className="in"
                    value={subject}
                    maxLength={256}
                    disabled={busy}
                    onChange={(e) => setSubject(e.target.value)}
                  />
                </label>
                <label className="stack gap-1">
                  Description
                  <textarea
                    className="in ta"
                    rows={4}
                    value={body}
                    maxLength={20000}
                    disabled={busy}
                    onChange={(e) => setBody(e.target.value)}
                  />
                </label>
              </>
            )}
          </div>
        </Modal>
      )}
    </>
  );
}

import type { SessionTask } from '@aieditor/shared';
import { useState } from 'react';
import { createPortal } from 'react-dom';
import { IconButton } from '../../../design/controls.tsx';
import { Icon } from '../../../design/Icon.tsx';
import { Modal } from '../../../design/Modal.tsx';
import { RollingNumber } from '../../../design/RollingNumber.tsx';
import { Sheet } from '../../../design/Sheet.tsx';
import { useApp } from '../../../state/app.tsx';
import { useTaskArchive } from '../data.ts';
import { taskRowText, taskStatus } from '../task.ts';
import { DeleteArchivedTasks } from './DeleteArchivedTasks.tsx';
import { TaskCriterion } from './TaskCriterion.tsx';
import './task.css';

// The adjacent text declares the progress to assistive technology.
export function TaskRing({ task }: { task: SessionTask }) {
  const { count, total } = taskStatus(task);
  const complete = total > 0 && count === total;
  // Only a ring that was seen unfinished draws its check. One that opens finished has it already.
  const [unfinishedOnce, setUnfinishedOnce] = useState(!complete);
  if (!complete && !unfinishedOnce) setUnfinishedOnce(true);
  return (
    <svg viewBox="0 0 24 24" className="task-ring" aria-hidden="true">
      <circle cx="12" cy="12" r="9" />
      <circle cx="12" cy="12" r="9" pathLength={1} strokeDasharray={`${total ? count / total : 0} 1`} />
      {complete && (
        <path
          className={unfinishedOnce ? 'task-check draw' : 'task-check'}
          d="M8 12.3l2.8 2.8L16.2 9.4"
          pathLength={1}
          // Drawn once: a tab that is shown again would start the animation over.
          onAnimationEnd={() => setUnfinishedOnce(false)}
        />
      )}
    </svg>
  );
}

/** A chat is an optional shortcut. Tasks without a chat still show their criteria and evidence. */
export function RepoTaskPin({
  repoId,
  task,
  archived,
  onOpen,
  picked,
  phone = false,
  rail = false,
}: {
  repoId: string;
  task: SessionTask;
  archived: boolean;
  onOpen?: (() => void) | undefined;
  /** During archive selection, onOpen toggles the row. */
  picked?: boolean | undefined;
  phone?: boolean;
  rail?: boolean;
}) {
  const { repos, labelOf } = useApp();
  const repo = repos.find((r) => r.id === repoId);
  const name = repo ? labelOf(repo) : 'Unknown repository';
  const [deleting, setDeleting] = useState(false);
  const [open, setOpen] = useState(false);
  const { archive, restore, busy } = useTaskArchive();
  const action = archived ? 'Restore task' : 'Archive task';
  const toggle = async () => {
    if (await (archived ? restore : archive)(repoId, task.revision, task.id)) setOpen(false);
  };
  const Panel = phone ? Sheet : Modal;
  const details = open && taskStatus(task);
  const show = onOpen ?? (() => setOpen(true));
  return (
    <>
      {rail ? (
        <button
          className="ib"
          type="button"
          title={`${name} · ${task.title} · ${taskRowText(task)}`}
          onClick={show}
        >
          <Icon name="layers" />
        </button>
      ) : (
        <div className={`repo-task-pin${archived ? ' archived-pin' : ''}${phone ? ' phone-pin' : ''}`}>
          <button
            type="button"
            className="bare task-pin"
            {...(!phone && { role: 'treeitem', 'aria-selected': picked })}
            onClick={show}
            data-testid="task-pin"
            title={task.title}
          >
            {picked === undefined ? (
              <TaskRing task={task} />
            ) : (
              <span className={`chk${picked ? ' on' : ''}`} aria-hidden="true" />
            )}
            <span className="grow">
              <span className="ell b">{task.title}</span>
              <span className="ell t2 sm">
                {(archived || phone) && `${name} · `}
                {archived ? taskRowText(task) : <RollingNumber value={taskRowText(task)} />}
              </span>
            </span>
            {picked === undefined && <Icon name="cr" size="s" />}
          </button>
          {picked === undefined && (
            <span className="task-pin-actions">
              <IconButton
                ghost
                size="s"
                icon={archived ? 'undo' : 'archive'}
                label={`${action} · ${task.title}`}
                title={action}
                disabled={busy}
                data-testid={archived ? 'task-restore' : 'task-archive'}
                onClick={() => void toggle()}
              />
              {archived && (
                <IconButton
                  ghost
                  size="s"
                  className="bad"
                  icon="trash"
                  label={`Delete archived task · ${task.title}`}
                  title="Delete archived task"
                  disabled={busy}
                  data-testid="task-delete-archived"
                  onClick={() => setDeleting(true)}
                />
              )}
            </span>
          )}
        </div>
      )}
      {deleting && <DeleteArchivedTasks tasks={[{ repoId, task }]} onClose={() => setDeleting(false)} />}
      {details &&
        !deleting &&
        createPortal(
          <Panel title={archived ? 'Archived task' : 'Repository task'} onClose={() => setOpen(false)}>
            <div className="stack gap-3">
              <div>
                <div className="sm t2">
                  {name} · {taskRowText(task)}
                </div>
                <strong className="lg">{task.title}</strong>
                {task.description && <div className="pre-wrap">{task.description}</div>}
              </div>
              {[...details.open, ...details.verified].map(({ criterion, index }) => (
                <TaskCriterion key={`${index}-${criterion.text}`} criterion={criterion} phone={phone} />
              ))}
              <button type="button" className="btn" disabled={busy} onClick={() => void toggle()}>
                {action}
              </button>
              {archived && (
                <button type="button" className="btn bad" disabled={busy} onClick={() => setDeleting(true)}>
                  Delete archived task…
                </button>
              )}
            </div>
          </Panel>,
          document.body,
        )}
    </>
  );
}

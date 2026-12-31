import type { SessionTask } from '@aieditor/shared';
import { useState } from 'react';
import { createPortal } from 'react-dom';
import { IconButton } from '../../../design/controls.tsx';
import { Icon } from '../../../design/Icon.tsx';
import { Modal } from '../../../design/Modal.tsx';
import { useApp } from '../../../state/app.tsx';
import { useRestoreTask } from '../data.ts';
import { taskStatus } from '../task.ts';
import { DeleteArchivedTasks } from './DeleteArchivedTasks.tsx';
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

/** A removed task in Archive. */
export function ArchivedTaskPin({
  repoId,
  task,
  onToggle,
  picked,
}: {
  repoId: string;
  task: SessionTask;
  /** During archive selection a click picks the row. */
  onToggle?: (() => void) | undefined;
  picked?: boolean | undefined;
}) {
  const { repos, labelOf } = useApp();
  const repo = repos.find((r) => r.id === repoId);
  const name = repo ? labelOf(repo) : 'Unknown repository';
  const [deleting, setDeleting] = useState(false);
  const [open, setOpen] = useState(false);
  const [restore, busy] = useRestoreTask();
  const { count, total } = taskStatus(task);
  return (
    <>
      <div className="repo-task-pin archived-pin">
        <button
          type="button"
          className="bare task-pin"
          role="treeitem"
          aria-selected={picked}
          onClick={onToggle ?? (() => setOpen(true))}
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
              {name}
              {total > 0 && ` · ${count}/${total}`}
            </span>
          </span>
          {picked === undefined && <Icon name="cr" size="s" />}
        </button>
        {picked === undefined && (
          <span className="task-pin-actions">
            <IconButton
              ghost
              size="s"
              icon="undo"
              label={`Restore task · ${task.title}`}
              title="Restore task"
              disabled={busy}
              data-testid="task-restore"
              onClick={() => void restore(repoId, task)}
            />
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
          </span>
        )}
      </div>
      {deleting && <DeleteArchivedTasks tasks={[{ repoId, task }]} onClose={() => setDeleting(false)} />}
      {open &&
        !deleting &&
        createPortal(
          <Modal title={task.title} onClose={() => setOpen(false)}>
            <div className="stack gap-3">
              {task.description && <div className="pre-wrap">{task.description}</div>}
              {task.criteria.map(({ text, met }, index) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: a read-only list whose items may share their text
                <div key={index} className="archived-task-item">
                  <span className={`chk${met ? ' on' : ''}`} role="img" aria-label={met ? 'Done' : 'Open'} />
                  <span className="grow pre-wrap">{text}</span>
                </div>
              ))}
              <button
                type="button"
                className="btn"
                disabled={busy}
                onClick={() => void restore(repoId, task)}
              >
                Restore task
              </button>
              <button type="button" className="btn bad" disabled={busy} onClick={() => setDeleting(true)}>
                Delete archived task…
              </button>
            </div>
          </Modal>,
          document.body,
        )}
    </>
  );
}

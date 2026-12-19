import type { SessionTask } from '@aieditor/shared';
import { Icon } from '../../../design/Icon.tsx';
import { RollingNumber } from '../../../design/RollingNumber.tsx';
import { taskRowText, taskStatus } from '../task.ts';
import './task.css';

// The adjacent text declares the progress to assistive technology.
export function TaskRing({ task }: { task: SessionTask }) {
  const { count, total } = taskStatus(task);
  return (
    <svg viewBox="0 0 24 24" className="task-ring" aria-hidden="true">
      <circle cx="12" cy="12" r="9" />
      <circle cx="12" cy="12" r="9" pathLength={total} strokeDasharray={`${count} ${total}`} />
    </svg>
  );
}

export function TaskPin({
  task,
  onClick,
  phone,
}: {
  task: SessionTask;
  onClick: () => void;
  phone?: boolean;
}) {
  return (
    <button
      type="button"
      className="bare task-pin"
      role={phone ? undefined : 'treeitem'}
      onClick={onClick}
      data-testid="task-pin"
      title={task.title}
    >
      <TaskRing task={task} />
      <span className="grow">
        <span className="ell b">{task.title}</span>
        <RollingNumber className="t2 sm" value={taskRowText(task)} />
      </span>
      <Icon name="cr" size="s" />
    </button>
  );
}
